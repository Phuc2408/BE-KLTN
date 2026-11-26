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
    if (role !== 'student') throw forbidden('Only students in a group can add papers.');
    const person = personOf(user);
    const group = await this.conferences.groupOfMember(conferenceId, person.email);
    if (!group) {
      throw conflict(
        'NO_GROUP',
        'You are not in a group yet. Open a group invite link or ask an administrator to add you.',
      );
    }
    if (!input.projectId) throw invalid('Choose the project that holds the paper.');
    const groupAlreadyHasPaper = conflict(
      'GROUP_ALREADY_HAS_PAPER',
      'Each group can have only one paper in a conference. Open the existing paper to edit it or submit a new version.',
    );
    if (await this.conferences.paperCountInGroup(group.id)) throw groupAlreadyHasPaper;
    try {
      await this.projects.requireRole(input.projectId, user.id, EDITORS);
    } catch {
      throw forbidden('You need the owner or editor role on this project to attach it as a paper.');
    }
    const alreadyAttached = conflict(
      'PROJECT_ALREADY_PAPER',
      'This project is already attached to another paper.',
    );
    if (await this.papers.isProjectAttached(input.projectId)) throw alreadyAttached;

    const title = input.title.trim() || 'Untitled paper';
    let paperId: string;
    try {
      paperId = await this.papers.create(
        { conferenceId, groupId: group.id, projectId: input.projectId, title },
        person,
      );
    } catch (error) {
      if (isUniqueViolation(error)) {
        const databaseError = error as {
          constraint?: string;
          driverError?: { constraint?: string };
        };
        if (
          (databaseError.driverError?.constraint ?? databaseError.constraint) === 'uq_papers_group'
        )
          throw groupAlreadyHasPaper;
        throw alreadyAttached;
      }
      throw error;
    }
    await this.notifications.notify(
      group.memberEmails.filter((email) => email !== person.email),
      `New paper in ${group.name}`,
      `${person.name} added “${title}” to ${conference.name}.`,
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
    if (role !== 'student') throw forbidden('Only the authoring group can edit the paper.');
    const trimmed = title.trim();
    if (!trimmed) throw invalid('The paper title cannot be empty.');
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
      throw forbidden('Only an administrator can remove a group’s paper.');
    if (role === 'student' && (paper.status === 'approved' || paper.status === 'completed')) {
      throw forbidden('The paper is approved; only an administrator can remove it.');
    }
    const fileIds = await this.papers.delete(paper.id);
    await this.storage.remove(fileIds);
    await this.notifications.notify(
      canRunConferences(user)
        ? paper.memberEmails
        : conference.reviewers.map((reviewer) => reviewer.email),
      `The paper “${paper.title}” was removed`,
      `${personOf(user).name} removed the paper from ${conference.name}.`,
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
    if (role !== 'student') throw forbidden('Only the authoring group can submit the paper.');
    await this.projects.requireRole(paper.projectId, user.id, EDITORS);
    if (isPastDeadline(conference.deadline)) {
      throw conflict(
        'DEADLINE_PASSED',
        `The deadline (${conference.deadline}) has passed. Contact an administrator for an extension.`,
      );
    }
    if (!file) throw invalid('The PDF file is missing.');
    if (!isPdf(file.buffer)) {
      throw new ApiException(
        'INVALID_PDF',
        'The uploaded file is not a PDF.',
        HttpStatus.UNPROCESSABLE_ENTITY,
      );
    }
    const reported = Math.floor(Number(input.pageCount));
    const pageCount =
      countPdfPages(file.buffer) ?? (Number.isFinite(reported) && reported > 0 ? reported : null);
    if (conference.maxPages && pageCount && pageCount > conference.maxPages) {
      throw new ApiException(
        'PAGE_LIMIT_EXCEEDED',
        `The paper is ${pageCount} pages long, over the ${conference.maxPages}-page limit.`,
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
      `${paper.groupName} submitted v${number}: ${paper.title}`,
      note || 'A new paper is waiting for your review.',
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
    if (!version) throw notFound('VERSION_NOT_FOUND', 'Version not found.');
    const body = await this.storage.get(version.id);
    if (!body) throw notFound('VERSION_NOT_FOUND', 'The PDF of this version was not found.');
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
      throw forbidden('Only the authoring group and the assigned lecturers can discuss comments.');
    if (!input.parentId && !isAdvisorOf(conference, user))
      throw forbidden(
        'Only assigned lecturers can create comments. Students can reply to comments.',
      );
    const text = input.text?.trim() ?? '';
    if (!text && images.length === 0) throw invalid('Write a comment or attach an image.');
    if (images.length > MAX_COMMENT_IMAGES) {
      throw invalid(`A comment can have at most ${MAX_COMMENT_IMAGES} images.`);
    }
    if (images.some((image) => !COMMENT_IMAGE_TYPES.includes(image.mimetype))) {
      throw invalid('Only PNG, JPEG, GIF or WebP images can be attached.');
    }
    if (images.some((image) => image.size > MAX_COMMENT_IMAGE_BYTES)) {
      throw invalid(`Each image can be at most ${MAX_COMMENT_IMAGE_BYTES / 1024 / 1024} MB.`);
    }
    const version = isUuid(input.versionId)
      ? await this.papers.findVersion(paper.id, input.versionId)
      : null;
    if (!version) throw notFound('VERSION_NOT_FOUND', 'Version not found.');

    const parent = input.parentId ? await this.papers.findComment(paper.id, input.parentId) : null;
    if (input.parentId && (!parent || parent.versionId !== version.id)) {
      throw notFound('COMMENT_NOT_FOUND', 'The parent comment is not on this version.');
    }
    if (parent && input.selection !== undefined)
      throw invalid('Only a top-level comment can quote a selected passage.');
    const general = parent ? parent.page === null : input.scope === 'paper';
    if (general && input.selection !== undefined)
      throw invalid('General feedback cannot quote a PDF passage.');
    const page = parent ? parent.page : general ? null : input.page!;
    const x = parent ? parent.x : general ? null : input.x!;
    const y = parent ? parent.y : general ? null : input.y!;
    const selection =
      parent || general ? null : parseCommentSelection(input.selection, page!, version.pageCount);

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
          page,
          x,
          y,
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
      `${personOf(user).name} ${parent ? 'replied to a comment' : 'commented'}: ${paper.title}`,
      text || 'Images attached in the PDF discussion.',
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
    if (comment.authorId !== user.id) throw forbidden('Only the author can delete a comment.');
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
    if (!attachment || !body) throw notFound('ATTACHMENT_NOT_FOUND', 'Image not found.');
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
      throw forbidden('Only an assigned lecturer can review the paper.');
    const current = await this.paperDto(paper.id);
    const version = current.versions.find((item) => item.id === versionId);
    if (!version || current.versions.at(-1)?.id !== versionId)
      throw conflict('PAPER_VERSION_STALE', 'Open the current PDF version to review it.');

    const trimmed = note.trim();
    await this.papers.recordReview(paper.id, versionId, decision, trimmed, personOf(user));
    const discussionCount = current.comments.filter(
      (comment) => comment.versionId === version.id,
    ).length;
    await this.notifications.notify(
      paper.memberEmails,
      decision === 'approved'
        ? `${conference.name}: v${version.number} approved`
        : `${conference.name}: changes requested on v${version.number}`,
      trimmed ||
        (discussionCount
          ? `${discussionCount} ${discussionCount === 1 ? 'thread' : 'threads'} on this PDF.`
          : paper.title),
      paperHref(paper),
    );
    return this.paperDto(paper.id);
  }

  /** Manual confirmation AFTER actual external submission; downloading has no side effect. */
  async complete(paperId: string, user: AuthenticatedUser, versionId: string): Promise<PaperDto> {
    const { conference, paper } = await this.access.requirePaper(paperId, user);
    if (!isAdvisorOf(conference, user))
      throw forbidden('Only an assigned lecturer can mark the paper as submitted.');

    const current = await this.paperDto(paper.id);
    const version = current.versions.find((item) => item.id === versionId);
    if (!version) throw notFound('VERSION_NOT_FOUND', 'PDF version not found.');
    const newlyConfirmed = await this.papers.confirmExternalSubmission(
      paper.id,
      versionId,
      personOf(user),
    );
    if (newlyConfirmed)
      await this.notifications.notify(
        paper.memberEmails,
        `${conference.name}: paper submitted`,
        `A lecturer confirmed the FINAL PDF v${version.number} was submitted to the conference.`,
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
    if (!row) throw notFound('PAPER_NOT_FOUND', 'Paper not found.');
    const [dto] = await this.papers.toDtos([row]);
    return dto;
  }

  private async commentDto(paperId: string, commentId: string): Promise<PaperCommentDto> {
    const paper = await this.paperDto(paperId);
    const comment = paper.comments.find((item) => item.id === commentId);
    if (!comment) throw notFound('COMMENT_NOT_FOUND', 'Comment not found.');
    return comment;
  }

  private async requireComment(
    paperId: string,
    commentId: string,
  ): Promise<{ id: string; authorId: string; attachmentIds: string[] }> {
    const comment = isUuid(commentId) ? await this.papers.findComment(paperId, commentId) : null;
    if (!comment) throw notFound('COMMENT_NOT_FOUND', 'Comment not found.');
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
