import { randomUUID } from 'node:crypto';
import type { Readable } from 'node:stream';
import { HttpStatus, Injectable } from '@nestjs/common';
import type { AuthenticatedUser } from '../../shared/auth/current-user.decorator';
import type { EmptyResponseDto } from '../../shared/dto/empty-response.dto';
import { ApiException } from '../../shared/http';
import { isUuid } from '../../shared/validation';
import { AssetStorage } from '../projects/asset-storage';
import { EDITORS, ProjectsService } from '../projects/projects.service';
import {
  advisorIdOf,
  canRunConferences,
  canSeePaper,
  conferenceHref,
  ConferenceAccess,
  conflict,
  forbidden,
  invalid,
  isUniqueViolation,
  isAdvisorOf,
  notFound,
  paperHref,
  personOf,
  toConferenceDto,
} from './conference-access';
import type {
  ConferenceRole,
  ConferenceRow,
  PaperByProjectResponseDto,
  PaperCommentDto,
  PaperDetailResponseDto,
  PaperDto,
  PaperLinkListResponseDto,
  PaperRow,
  ReviewDecision,
} from './conference.types';
import { ConferencesRepository } from './conferences.repository';
import type { CreateCommentRequestDto } from './dto/create-comment-request.dto';
import { normalizeEmail } from './emails';
import { NotificationsService } from './notifications.service';
import { PapersRepository } from './papers.repository';
import { countPdfPages, isPdf } from './pdf-pages';
import { parseCommentSelection } from './comment-selection';

export const MAX_PDF_BYTES = 25 * 1024 * 1024;
export const MAX_COMMENT_IMAGES = 4;
export const MAX_COMMENT_IMAGE_BYTES = 5 * 1024 * 1024;
/** Raster formats only: an SVG can carry script. */
const COMMENT_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];

/** Conferences run on Vietnam time: submissions close at the end of the deadline day there. */
const DEADLINE_UTC_OFFSET = '+07:00';

export const isPastDeadline = (deadline: string | null, now = Date.now()): boolean =>
  deadline !== null && now > Date.parse(`${deadline}T23:59:59.999${DEADLINE_UTC_OFFSET}`);

export interface UploadedFile {
  originalname: string;
  mimetype: string;
  size: number;
  buffer: Buffer;
}

/** A group's papers: PDF versions, the advisor's pinned comments and the review. */
@Injectable()
export class PapersService {
  constructor(
    private readonly access: ConferenceAccess,
    private readonly conferences: ConferencesRepository,
    private readonly papers: PapersRepository,
    private readonly projects: ProjectsService,
    private readonly notifications: NotificationsService,
    private readonly storage: AssetStorage,
  ) {}

  /** A paper is one of the author's projects, and belongs to their whole group. */
  async create(
    conferenceId: string,
    input: { projectId: string; title: string },
    user: AuthenticatedUser,
  ): Promise<PaperDto> {
    const { conference, role } = await this.access.requireConference(conferenceId, user);
    if (role !== 'student') throw forbidden('Chỉ sinh viên trong nhóm mới thêm được bài.');
    const person = personOf(user);
    const group = await this.conferences.groupOfMember(conferenceId, person.email);
    if (!group) {
      throw conflict(
        'NO_GROUP',
        'Bạn chưa thuộc nhóm nào. Mở link mời nhóm hoặc nhờ Admin thêm bạn vào nhóm.',
      );
    }
    if (!input.projectId) throw invalid('Hãy chọn project chứa bài viết.');
    try {
      await this.projects.requireRole(input.projectId, user.id, EDITORS);
    } catch {
      throw forbidden('Bạn cần quyền owner hoặc editor của project này để gắn nó làm bài.');
    }
    const alreadyAttached = conflict(
      'PROJECT_ALREADY_PAPER',
      'Project này đã được gắn vào một bài khác.',
    );
    if (await this.papers.isProjectAttached(input.projectId)) throw alreadyAttached;

    const title = input.title.trim() || 'Bài chưa đặt tên';
    let paperId: string;
    try {
      paperId = await this.papers.create(
        { conferenceId, groupId: group.id, projectId: input.projectId, title },
        person,
      );
    } catch (error) {
      if (isUniqueViolation(error)) throw alreadyAttached;
      throw error;
    }
    await this.notifications.notify(
      group.memberEmails.filter((email) => email !== person.email),
      `${group.name} có bài mới`,
      `${person.name} thêm “${title}” vào ${conference.name}.`,
      conferenceHref(conferenceId),
    );
    return this.paperDto(paperId);
  }

  async links(user: AuthenticatedUser): Promise<PaperLinkListResponseDto> {
    return {
      links: await this.papers.linksFor(
        advisorIdOf(user),
        normalizeEmail(user.email),
        canRunConferences(user),
      ),
    };
  }

  /** Anyone who can see the paper reaches it from its project; everyone else gets nulls. */
  async byProject(projectId: string, user: AuthenticatedUser): Promise<PaperByProjectResponseDto> {
    const none = { conference: null, paper: null, currentUserRole: null };
    const paper = isUuid(projectId) ? await this.papers.findPaperByProject(projectId) : null;
    if (!paper) return none;
    const conference = await this.conferences.findConference(paper.conferenceId);
    const role = conference ? await this.access.roleIn(conference, user) : null;
    if (!conference || !role || !canSeePaper(paper, role, user)) return none;
    return this.detail(conference, paper, role);
  }

  async get(paperId: string, user: AuthenticatedUser): Promise<PaperDetailResponseDto> {
    const { conference, paper, role } = await this.access.requirePaper(paperId, user);
    return this.detail(conference, paper, role);
  }

  /** The group renames its paper; members are managed on the group. */
  async update(paperId: string, title: string, user: AuthenticatedUser): Promise<PaperDto> {
    const { paper, role } = await this.access.requirePaper(paperId, user);
    if (role !== 'student') throw forbidden('Chỉ nhóm tác giả mới sửa được thông tin bài.');
    const trimmed = title.trim();
    if (!trimmed) throw invalid('Tên bài không được để trống.');
    await this.papers.rename(paper.id, trimmed);
    return this.paperDto(paper.id);
  }

  /**
   * Takes a paper out of the conference; its LaTeX project is untouched. The
   * group may do this until the paper is approved, the advisor at any time.
   */
  async remove(paperId: string, user: AuthenticatedUser): Promise<EmptyResponseDto> {
    const { conference, paper, role } = await this.access.requirePaper(paperId, user);
    if (role !== 'student' && !canRunConferences(user))
      throw forbidden('Chỉ Admin mới gỡ được bài của nhóm.');
    if (role === 'student' && (paper.status === 'approved' || paper.status === 'completed')) {
      throw forbidden('Bài đã được duyệt, chỉ Admin mới gỡ được.');
    }
    const fileIds = await this.papers.delete(paper.id);
    await this.storage.remove(fileIds);
    await this.notifications.notify(
      canRunConferences(user)
        ? paper.memberEmails
        : conference.reviewers.map((reviewer) => reviewer.email),
      `Bài “${paper.title}” đã bị gỡ`,
      `${personOf(user).name} đã gỡ bài khỏi ${conference.name}.`,
      conferenceHref(conference.id),
    );
    return {};
  }

  /**
   * Saves a version after checking the conference's deadline and page limit.
   * The pages are counted from the file itself; the browser's count is only a
   * fallback for a PDF the counter cannot read.
   */
  async submitVersion(
    paperId: string,
    file: UploadedFile | undefined,
    input: { note?: string; pageCount?: string },
    user: AuthenticatedUser,
  ): Promise<PaperDto> {
    const { conference, paper, role } = await this.access.requirePaper(paperId, user);
    if (role !== 'student') throw forbidden('Chỉ nhóm tác giả mới gửi bài.');
    await this.projects.requireRole(paper.projectId, user.id, EDITORS);
    if (isPastDeadline(conference.deadline)) {
      throw conflict(
        'DEADLINE_PASSED',
        `Đã quá deadline (${conference.deadline}). Liên hệ Admin để gia hạn.`,
      );
    }
    if (!file) throw invalid('Thiếu file PDF.');
    if (!isPdf(file.buffer)) {
      throw new ApiException(
        'INVALID_PDF',
        'File tải lên không phải PDF.',
        HttpStatus.UNPROCESSABLE_ENTITY,
      );
    }
    const reported = Math.floor(Number(input.pageCount));
    const pageCount =
      countPdfPages(file.buffer) ?? (Number.isFinite(reported) && reported > 0 ? reported : null);
    if (conference.maxPages && pageCount && pageCount > conference.maxPages) {
      throw new ApiException(
        'PAGE_LIMIT_EXCEEDED',
        `Bài dài ${pageCount} trang, vượt giới hạn ${conference.maxPages} trang.`,
        HttpStatus.UNPROCESSABLE_ENTITY,
      );
    }

    const note = input.note?.trim() ?? '';
    const versionId = randomUUID();
    await this.storage.put(versionId, file.buffer, 'application/pdf');
    let number: number;
    try {
      number = await this.papers.addVersion(
        paper.id,
        {
          id: versionId,
          fileName: fileName(file.originalname, 'paper.pdf'),
          size: file.size,
          pageCount,
          note,
        },
        personOf(user),
      );
    } catch (error) {
      await this.storage.remove([versionId]);
      throw error;
    }
    await this.notifications.notify(
      conference.reviewers.map((reviewer) => reviewer.email),
      `${paper.groupName} gửi v${number}: ${paper.title}`,
      note || 'Bài mới đang chờ bạn duyệt.',
      paperHref(paper),
    );
    return this.paperDto(paper.id);
  }

  async versionPdf(
    paperId: string,
    versionId: string,
    user: AuthenticatedUser,
  ): Promise<{ name: string; body: Readable }> {
    const { paper } = await this.access.requirePaper(paperId, user);
    const version = isUuid(versionId) ? await this.papers.findVersion(paper.id, versionId) : null;
    if (!version) throw notFound('VERSION_NOT_FOUND', 'Không tìm thấy phiên bản.');
    const body = await this.storage.get(version.id);
    if (!body) throw notFound('VERSION_NOT_FOUND', 'Không tìm thấy file PDF của phiên bản này.');
    return { name: version.fileName, body };
  }

  /** A comment pinned on a page of one version, with up to four images. */
  async addComment(
    paperId: string,
    input: CreateCommentRequestDto,
    images: UploadedFile[],
    user: AuthenticatedUser,
  ): Promise<PaperCommentDto> {
    const { conference, paper, role } = await this.access.requirePaper(paperId, user);
    if (role !== 'student' && !isAdvisorOf(conference, user))
      throw forbidden('Chỉ nhóm tác giả và giảng viên được phân công mới trao đổi nhận xét.');
    const text = input.text?.trim() ?? '';
    if (!text && images.length === 0) throw invalid('Hãy nhập góp ý hoặc đính kèm ảnh.');
    if (images.length > MAX_COMMENT_IMAGES) {
      throw invalid(`Mỗi góp ý đính kèm tối đa ${MAX_COMMENT_IMAGES} ảnh.`);
    }
    if (images.some((image) => !COMMENT_IMAGE_TYPES.includes(image.mimetype))) {
      throw invalid('Chỉ đính kèm được ảnh PNG, JPEG, GIF hoặc WebP.');
    }
    if (images.some((image) => image.size > MAX_COMMENT_IMAGE_BYTES)) {
      throw invalid(`Mỗi ảnh tối đa ${MAX_COMMENT_IMAGE_BYTES / 1024 / 1024}MB.`);
    }
    const version = isUuid(input.versionId)
      ? await this.papers.findVersion(paper.id, input.versionId)
      : null;
    if (!version) throw notFound('VERSION_NOT_FOUND', 'Không tìm thấy phiên bản.');

    const parent = input.parentId ? await this.papers.findComment(paper.id, input.parentId) : null;
    if (input.parentId && (!parent || parent.versionId !== version.id)) {
      throw notFound('COMMENT_NOT_FOUND', 'Nhận xét gốc không thuộc phiên bản này.');
    }
    if (parent && input.selection !== undefined) throw invalid('Đoạn được chọn chỉ thuộc nhận xét gốc.');
    const selection = parent ? null : parseCommentSelection(input.selection, input.page, version.pageCount);

    const attachments = images.map((image) => ({
      id: randomUUID(),
      name: fileName(image.originalname, 'image'),
      mimeType: image.mimetype,
      size: image.size,
    }));
    const stored: string[] = [];
    let commentId: string;
    try {
      for (const [index, attachment] of attachments.entries()) {
        await this.storage.put(attachment.id, images[index].buffer, attachment.mimeType);
        stored.push(attachment.id);
      }
      commentId = await this.papers.addComment(
        paper.id,
        {
          versionId: version.id,
          parentId: parent?.id,
          page: parent?.page ?? input.page,
          x: parent?.x ?? input.x,
          y: parent?.y ?? input.y,
          text,
          attachments,
          selection,
        },
        personOf(user),
        role === 'student' ? 'student' : 'advisor',
      );
    } catch (error) {
      await this.storage.remove(stored);
      throw error;
    }
    const self = normalizeEmail(user.email);
    await this.notifications.notify(
      [
        ...new Set([
          ...paper.memberEmails,
          ...conference.reviewers.map((reviewer) => reviewer.email),
        ]),
      ].filter((email) => email !== self),
      `${personOf(user).name} ${parent ? 'trả lời nhận xét' : 'gửi nhận xét'}: ${paper.title}`,
      text || 'Có ảnh đính kèm trong trao đổi về PDF.',
      paperHref(paper),
    );
    return this.commentDto(paper.id, commentId);
  }

  async setCommentResolved(
    paperId: string,
    commentId: string,
    resolved: boolean,
    user: AuthenticatedUser,
  ): Promise<PaperCommentDto> {
    const { paper } = await this.access.requirePaper(paperId, user);
    const comment = await this.requireComment(paper.id, commentId);
    await this.papers.setCommentResolved(comment.id, resolved);
    return this.commentDto(paper.id, comment.id);
  }

  async deleteComment(
    paperId: string,
    commentId: string,
    user: AuthenticatedUser,
  ): Promise<EmptyResponseDto> {
    const { paper } = await this.access.requirePaper(paperId, user);
    const comment = await this.requireComment(paper.id, commentId);
    if (comment.authorId !== user.id) throw forbidden('Chỉ người viết mới xoá được góp ý.');
    await this.papers.deleteComment(comment.id);
    await this.storage.remove(comment.attachmentIds);
    return {};
  }

  async attachment(
    paperId: string,
    attachmentId: string,
    user: AuthenticatedUser,
  ): Promise<{ name: string; mimeType: string; body: Readable }> {
    const { paper } = await this.access.requirePaper(paperId, user);
    const attachment = isUuid(attachmentId)
      ? await this.papers.findAttachment(paper.id, attachmentId)
      : null;
    const body = attachment ? await this.storage.get(attachment.id) : null;
    if (!attachment || !body) throw notFound('ATTACHMENT_NOT_FOUND', 'Không tìm thấy ảnh.');
    return { name: attachment.name, mimeType: attachment.mimeType, body };
  }

  /** The advisor answers the latest submitted version. */
  async review(
    paperId: string,
    decision: ReviewDecision,
    note: string,
    user: AuthenticatedUser,
    versionId: string,
  ): Promise<PaperDto> {
    const { conference, paper } = await this.access.requirePaper(paperId, user);
    if (!isAdvisorOf(conference, user))
      throw forbidden('Chỉ giảng viên được phân công mới duyệt bài.');
    const current = await this.paperDto(paper.id);
    const version = current.versions.find((item) => item.id === versionId);
    if (!version || current.versions.at(-1)?.id !== versionId)
      throw conflict('PAPER_VERSION_STALE', 'Hãy mở đúng phiên bản PDF hiện tại để review.');

    const trimmed = note.trim();
    await this.papers.recordReview(paper.id, versionId, decision, trimmed, personOf(user));
    const discussionCount = current.comments.filter(
      (comment) => comment.versionId === version.id,
    ).length;
    await this.notifications.notify(
      paper.memberEmails,
      decision === 'approved'
        ? `${conference.name}: thầy/cô đã duyệt v${version.number}`
        : `${conference.name}: thầy/cô yêu cầu sửa v${version.number}`,
      trimmed || (discussionCount ? `${discussionCount} trao đổi trên PDF này.` : paper.title),
      paperHref(paper),
    );
    return this.paperDto(paper.id);
  }

  /** Manual confirmation AFTER actual external submission; downloading has no side effect. */
  async complete(paperId: string, user: AuthenticatedUser, versionId: string): Promise<PaperDto> {
    const { conference, paper } = await this.access.requirePaper(paperId, user);
    if (!isAdvisorOf(conference, user))
      throw forbidden('Chỉ giảng viên được phân công mới xác nhận đã nộp.');

    const current = await this.paperDto(paper.id);
    const version = current.versions.find((item) => item.id === versionId);
    if (!version) throw notFound('VERSION_NOT_FOUND', 'Không tìm thấy phiên bản PDF.');
    const newlyConfirmed = await this.papers.confirmExternalSubmission(
      paper.id,
      versionId,
      personOf(user),
    );
    if (newlyConfirmed)
      await this.notifications.notify(
        paper.memberEmails,
        `${conference.name}: giảng viên xác nhận đã nộp bài`,
        `Giảng viên xác nhận đã nộp PDF FINAL v${version.number} lên hội nghị bên ngoài.`,
        paperHref(paper),
      );
    return this.paperDto(paper.id);
  }

  // ------------------------------------------------------------ helpers

  private async detail(
    conference: ConferenceRow,
    paper: PaperRow,
    role: ConferenceRole,
  ): Promise<PaperDetailResponseDto> {
    const [members, [dto]] = await Promise.all([
      this.conferences.memberEmails([conference.id]),
      this.papers.toDtos([paper]),
    ]);
    return {
      conference: toConferenceDto(conference, members.get(conference.id) ?? [], role),
      paper: dto,
      currentUserRole: role,
    };
  }

  private async paperDto(paperId: string): Promise<PaperDto> {
    const row = await this.papers.findPaper(paperId);
    if (!row) throw notFound('PAPER_NOT_FOUND', 'Không tìm thấy bài.');
    const [dto] = await this.papers.toDtos([row]);
    return dto;
  }

  private async commentDto(paperId: string, commentId: string): Promise<PaperCommentDto> {
    const paper = await this.paperDto(paperId);
    const comment = paper.comments.find((item) => item.id === commentId);
    if (!comment) throw notFound('COMMENT_NOT_FOUND', 'Không tìm thấy góp ý.');
    return comment;
  }

  private async requireComment(
    paperId: string,
    commentId: string,
  ): Promise<{ id: string; authorId: string; attachmentIds: string[] }> {
    const comment = isUuid(commentId) ? await this.papers.findComment(paperId, commentId) : null;
    if (!comment) throw notFound('COMMENT_NOT_FOUND', 'Không tìm thấy góp ý.');
    return comment;
  }
}

/** Multipart file names arrive as Latin-1; browsers send UTF-8 bytes. */
function fileName(original: string, fallback: string): string {
  const name = Buffer.from(original ?? '', 'latin1')
    .toString('utf8')
    .replace(/[\\/\r\n]/g, '_');
  return name.trim().slice(0, 255) || fallback;
}
