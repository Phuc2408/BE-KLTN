import { Injectable } from '@nestjs/common';
import type { AuthenticatedUser } from '../../shared/auth/current-user.decorator';
import type { EmptyResponseDto } from '../../shared/dto/empty-response.dto';
import { AssetStorage } from '../projects/asset-storage';
import {
  advisorIdOf,
  canRunConferences,
  conferenceHref,
  ConferenceAccess,
  conflict,
  forbidden,
  invalid,
  isAdvisorOf,
  isUniqueViolation,
  newInviteCode,
  personOf,
  toConferenceDto,
  toGroupDto,
} from './conference-access';
import type {
  ConferenceDetailResponseDto,
  ConferenceDto,
  ConferenceGroupDto,
  ConferenceInviteDto,
  ConferenceListResponseDto,
  ConferenceRole,
  ConferenceSettings,
} from './conference.types';
import { ConferencesRepository } from './conferences.repository';
import type {
  ConferenceSettingsRequestDto,
  CreateConferenceRequestDto,
} from './dto/conference-settings-request.dto';
import { normalizeEmail, uniqueEmails } from './emails';
import { NotificationsService } from './notifications.service';
import { PapersRepository } from './papers.repository';

/** Conferences, their students, join links and groups. */
@Injectable()
export class ConferencesService {
  constructor(
    private readonly access: ConferenceAccess,
    private readonly conferences: ConferencesRepository,
    private readonly papers: PapersRepository,
    private readonly notifications: NotificationsService,
    private readonly storage: AssetStorage,
  ) {}

  /** Paper counts cover what the caller sees: every paper, or their group's. */
  async list(user: AuthenticatedUser): Promise<ConferenceListResponseDto> {
    const email = normalizeEmail(user.email);
    const rows = await this.conferences.listForUser(
      advisorIdOf(user),
      email,
      canRunConferences(user),
    );
    const ids = rows.map((row) => row.id);
    const [members, statuses, ownGroups] = await Promise.all([
      this.conferences.memberEmails(ids),
      this.papers.statusesIn(ids),
      this.conferences.groupIdsOf(email, ids),
    ]);

    return {
      conferences: rows.map((row) => {
        const role: ConferenceRole = canRunConferences(user)
          ? 'admin'
          : isAdvisorOf(row, user)
            ? 'advisor'
            : 'student';
        const visible = statuses.filter(
          (paper) =>
            paper.conferenceId === row.id &&
            (role !== 'student' || paper.groupId === ownGroups.get(row.id)),
        );
        return {
          ...toConferenceDto(row, members.get(row.id) ?? [], role),
          paperCount: visible.length,
          pendingCount: visible.filter((paper) => paper.status === 'submitted').length,
          approvedCount: visible.filter(
            (paper) => paper.status === 'approved' || paper.status === 'completed',
          ).length,
          currentUserRole: role,
        };
      }),
    };
  }

  async create(input: CreateConferenceRequestDto, user: AuthenticatedUser): Promise<ConferenceDto> {
    if (!canRunConferences(user)) {
      throw forbidden('Chỉ Admin mới được tạo hội nghị.');
    }
    const settings = cleanSettings(input);
    const advisor = personOf(user);
    const memberEmails = uniqueEmails(input.memberEmails ?? []).filter(
      (email) => email !== advisor.email,
    );
    const conferenceId = await this.conferences.create(
      settings,
      advisor,
      newInviteCode(),
      memberEmails,
      uniqueEmails(input.reviewerEmails ?? []),
    );
    await this.notifications.notify(
      memberEmails,
      `Bạn được mời vào ${settings.name}`,
      `${advisor.name} đã thêm bạn vào hội nghị.`,
      conferenceHref(conferenceId),
    );
    return this.conferenceDto(conferenceId, 'admin');
  }

  async update(
    conferenceId: string,
    input: ConferenceSettingsRequestDto,
    user: AuthenticatedUser,
  ): Promise<ConferenceDto> {
    await this.access.requireManager(conferenceId, user, 'Chỉ Admin mới sửa được cài đặt.');
    await this.conferences.update(conferenceId, cleanSettings(input));
    return this.conferenceDto(conferenceId, 'admin');
  }

  async get(conferenceId: string, user: AuthenticatedUser): Promise<ConferenceDetailResponseDto> {
    const { conference, role } = await this.access.requireConference(conferenceId, user);
    const email = normalizeEmail(user.email);
    const [groups, members, ungroupedEmails] = await Promise.all([
      this.conferences.listGroups(conferenceId),
      this.conferences.memberEmails([conferenceId]),
      this.conferences.ungroupedEmails(conferenceId),
    ]);
    const visibleGroups = groups
      .filter((group) => role !== 'student' || group.memberEmails.includes(email))
      .sort((first, second) => first.name.localeCompare(second.name, 'vi'));
    // A student sees only their own group's papers, and none before they have a group.
    const ownGroup = role === 'student' ? (visibleGroups[0] ?? null) : null;
    const paperRows =
      role !== 'student' || ownGroup
        ? await this.papers.listPapers(conferenceId, ownGroup?.id)
        : [];

    return {
      conference: toConferenceDto(conference, members.get(conferenceId) ?? [], role),
      groups: visibleGroups.map((group) => toGroupDto(group, role)),
      papers: await this.papers.toDtos(paperRows),
      ungroupedEmails,
      currentUserRole: role,
    };
  }

  /** Someone taken out of the conference leaves their group too. */
  async setMembers(
    conferenceId: string,
    emails: string[],
    user: AuthenticatedUser,
  ): Promise<ConferenceDto> {
    const conference = await this.access.requireManager(
      conferenceId,
      user,
      'Chỉ Admin mới quản lý được thành viên.',
    );
    const next = uniqueEmails(emails).filter((email) => email !== conference.advisorEmail);
    const added = await this.conferences.replaceMembers(conferenceId, next);
    await this.notifications.notify(
      added,
      `Bạn được mời vào ${conference.name}`,
      `${conference.advisorName} đã thêm bạn vào hội nghị.`,
      conferenceHref(conferenceId),
    );
    return this.conferenceDto(conferenceId, 'admin');
  }

  async setReviewers(
    conferenceId: string,
    emails: string[],
    user: AuthenticatedUser,
  ): Promise<ConferenceDto> {
    const conference = await this.access.requireManager(
      conferenceId,
      user,
      'Chỉ Admin mới phân công giảng viên.',
    );
    const wanted = uniqueEmails(emails);
    if (!wanted.length) throw invalid('Cần ít nhất một giảng viên được phân công.');
    await this.conferences.replaceReviewers(conferenceId, wanted);
    await this.notifications.notify(
      wanted.filter((email) => !conference.reviewers.some((reviewer) => reviewer.email === email)),
      `Bạn được phân công review tại ${conference.name}`,
      'Bạn có thể xem PDF, trao đổi và duyệt các bài trong hội nghị này.',
      conferenceHref(conferenceId),
    );
    return this.conferenceDto(conferenceId, 'admin');
  }

  /** Issues a new join link; the old one stops working. */
  async regenerateInvite(conferenceId: string, user: AuthenticatedUser): Promise<ConferenceDto> {
    await this.access.requireManager(conferenceId, user, 'Chỉ Admin mới đổi được link mời.');
    await this.conferences.setInviteCode(conferenceId, newInviteCode());
    return this.conferenceDto(conferenceId, 'admin');
  }

  /** Removes the conference with its groups, papers and their files; projects stay. */
  async delete(conferenceId: string, user: AuthenticatedUser): Promise<EmptyResponseDto> {
    await this.access.requireManager(conferenceId, user, 'Chỉ Admin mới xoá được hội nghị.');
    const fileIds = await this.papers.fileIdsInConference(conferenceId);
    await this.conferences.delete(conferenceId);
    await this.storage.remove(fileIds);
    return {};
  }

  async getInvite(code: string, user: AuthenticatedUser): Promise<ConferenceInviteDto> {
    const { conference, group } = await this.access.findInvite(code);
    const role = await this.access.roleIn(conference, user);
    const inGroup = group ? group.memberEmails.includes(normalizeEmail(user.email)) : true;
    return {
      conferenceId: conference.id,
      name: conference.name,
      advisorName: conference.advisorName,
      deadline: conference.deadline,
      alreadyMember: (role !== null && role !== 'student') || (role !== null && inGroup),
      groupName: group?.name ?? null,
    };
  }

  /**
   * Joins the conference through its link, or through a group's link, which
   * also puts the student in that group unless they already have another.
   */
  async join(code: string, user: AuthenticatedUser): Promise<{ conferenceId: string }> {
    const { conference, group } = await this.access.findInvite(code);
    const role = await this.access.roleIn(conference, user);
    if (role !== null && role !== 'student') return { conferenceId: conference.id };

    const person = personOf(user);
    const current = await this.conferences.groupOfMember(conference.id, person.email);
    if (group && current && current.id !== group.id) {
      throw conflict(
        'ALREADY_IN_GROUP',
        `Bạn đã thuộc ${current.name} trong hội nghị này. Nhờ Admin chuyển nhóm nếu cần.`,
      );
    }

    if (!role) {
      await this.conferences.addMembers(conference.id, [person.email]);
      await this.notifications.notify(
        [conference.advisorEmail],
        `${person.name} đã tham gia ${conference.name}`,
        `${person.email} tham gia qua link mời${group ? ` của ${group.name}` : ''}.`,
        conferenceHref(conference.id),
      );
    }
    if (group && !current) {
      await this.notifications.notify(
        group.memberEmails,
        `${person.name} đã vào ${group.name}`,
        `${person.email} tham gia nhóm qua link mời.`,
        conferenceHref(conference.id),
      );
      await this.conferences.addGroupMembers(group.id, conference.id, [person.email]);
    }
    return { conferenceId: conference.id };
  }

  // ------------------------------------------------------------- groups

  /** The advisor creates empty groups; a student without one creates theirs and is in it. */
  async createGroup(
    conferenceId: string,
    name: string,
    user: AuthenticatedUser,
  ): Promise<ConferenceGroupDto> {
    const { conference, role } = await this.access.requireConference(conferenceId, user);
    if (!canRunConferences(user)) throw forbidden('Chỉ Admin mới được tạo nhóm.');
    const person = personOf(user);
    if (role === 'student' && (await this.conferences.groupOfMember(conferenceId, person.email))) {
      throw conflict('ALREADY_IN_GROUP', 'Bạn đã thuộc một nhóm trong hội nghị này.');
    }
    const groupName = await this.cleanGroupName(conferenceId, name);
    const groupId = await this.withUniqueName(groupName, () =>
      this.conferences.createGroup(
        conferenceId,
        groupName,
        newInviteCode(),
        role === 'student' ? person.email : null,
      ),
    );
    if (role === 'student') {
      await this.notifications.notify(
        [conference.advisorEmail],
        `${person.name} đã tạo ${groupName}`,
        `${person.email} đã tạo nhóm trong ${conference.name}.`,
        conferenceHref(conferenceId),
      );
    }
    return this.groupDto(groupId, role);
  }

  /** The advisor or any member renames the group. */
  async renameGroup(
    conferenceId: string,
    groupId: string,
    name: string,
    user: AuthenticatedUser,
  ): Promise<ConferenceGroupDto> {
    const { group, role } = await this.access.requireGroup(conferenceId, groupId, user);
    if (!canRunConferences(user)) throw forbidden('Chỉ Admin mới đổi được tên nhóm.');
    const groupName = await this.cleanGroupName(conferenceId, name, group.id);
    await this.withUniqueName(groupName, () => this.conferences.renameGroup(group.id, groupName));
    return this.groupDto(group.id, role);
  }

  /** A group with papers is kept: withdraw them first, so no work disappears with it. */
  async deleteGroup(
    conferenceId: string,
    groupId: string,
    user: AuthenticatedUser,
  ): Promise<EmptyResponseDto> {
    const { group } = await this.access.requireGroup(conferenceId, groupId, user);
    if (!canRunConferences(user)) throw forbidden('Chỉ Admin mới xoá được nhóm.');
    const paperCount = await this.conferences.paperCountInGroup(group.id);
    if (paperCount > 0) {
      throw conflict(
        'GROUP_HAS_PAPERS',
        `${group.name} còn ${paperCount} bài. Gỡ các bài khỏi hội nghị trước khi xoá nhóm.`,
      );
    }
    await this.conferences.deleteGroup(group.id);
    return {};
  }

  async regenerateGroupInvite(
    conferenceId: string,
    groupId: string,
    user: AuthenticatedUser,
  ): Promise<ConferenceGroupDto> {
    const { group, role } = await this.access.requireGroup(conferenceId, groupId, user);
    if (!canRunConferences(user)) throw forbidden('Chỉ Admin mới đổi được link mời nhóm.');
    await this.conferences.setGroupInviteCode(group.id, newInviteCode());
    return this.groupDto(group.id, role);
  }

  /**
   * The advisor or a member adds people by email. Someone not yet in the
   * conference joins it on the way, so a group can bring in a collaborator
   * without waiting for the advisor; someone in another group must leave it first.
   */
  async addGroupMembers(
    conferenceId: string,
    groupId: string,
    emails: string[],
    user: AuthenticatedUser,
  ): Promise<ConferenceGroupDto> {
    const { conference, group, role } = await this.access.requireGroup(conferenceId, groupId, user);
    if (!canRunConferences(user)) throw forbidden('Chỉ Admin mới thêm được thành viên nhóm.');
    const wanted = uniqueEmails(emails).filter((email) => !group.memberEmails.includes(email));
    if (wanted.includes(conference.advisorEmail)) {
      throw invalid('Người hướng dẫn không thuộc nhóm nào.');
    }
    const taken = await this.conferences.groupNamesOf(conference.id, wanted);
    if (taken.size > 0) {
      throw conflict(
        'ALREADY_IN_GROUP',
        `${[...taken].map(([email, name]) => `${email} đã thuộc ${name}`).join(', ')}.`,
      );
    }
    if (wanted.length === 0) return toGroupDto(group, role);

    const members = (await this.conferences.memberEmails([conference.id])).get(conference.id) ?? [];
    const newcomers = wanted.filter((email) => !members.includes(email));
    try {
      await this.conferences.addGroupMembers(group.id, conference.id, wanted);
    } catch (error) {
      // Someone joined another group between the check and the insert.
      if (isUniqueViolation(error)) {
        throw conflict('ALREADY_IN_GROUP', 'Có người vừa vào nhóm khác. Tải lại rồi thử lại.');
      }
      throw error;
    }

    const person = personOf(user);
    if (newcomers.length > 0 && role === 'student') {
      await this.notifications.notify(
        [conference.advisorEmail],
        `${group.name} thêm ${newcomers.length} người vào ${conference.name}`,
        `${person.name} đã thêm ${newcomers.join(', ')}.`,
        conferenceHref(conference.id),
      );
    }
    await this.notifications.notify(
      wanted,
      `Bạn được thêm vào ${group.name}`,
      `${person.name} thêm bạn vào ${group.name} của ${conference.name}.`,
      conferenceHref(conference.id),
    );
    return this.groupDto(group.id, role);
  }

  /** The advisor takes anyone out; a student can only leave. */
  async removeGroupMember(
    conferenceId: string,
    groupId: string,
    email: string,
    user: AuthenticatedUser,
  ): Promise<ConferenceGroupDto> {
    const { conference, group, role } = await this.access.requireGroup(conferenceId, groupId, user);
    const target = normalizeEmail(email);
    if (!canRunConferences(user) && target !== normalizeEmail(user.email)) {
      throw forbidden('Chỉ Admin mới bỏ được thành viên khác khỏi nhóm.');
    }
    await this.conferences.removeGroupMember(group.id, target);
    if (canRunConferences(user)) {
      await this.notifications.notify(
        [target],
        `Bạn đã được chuyển khỏi ${group.name}`,
        `${conference.advisorName} cập nhật nhóm trong ${conference.name}.`,
        conferenceHref(conference.id),
      );
    }
    return this.groupDto(group.id, role);
  }

  /** The advisor nudges a group, e.g. one that has not submitted yet. */
  async remindGroup(
    conferenceId: string,
    groupId: string,
    note: string,
    user: AuthenticatedUser,
  ): Promise<{ notified: number }> {
    const { conference, group } = await this.access.requireGroup(conferenceId, groupId, user);
    if (!canRunConferences(user)) throw forbidden('Chỉ Admin mới gửi nhắc nhở.');
    const deadline = conference.deadline ? ` Hạn nộp: ${conference.deadline}.` : '';
    await this.notifications.notify(
      group.memberEmails,
      `Nhắc nhở: ${group.name}`,
      `${note.trim() || `${conference.advisorName} nhắc nhóm hoàn thiện và gửi bài.`}${deadline}`,
      conferenceHref(conference.id),
    );
    return { notified: group.memberEmails.length };
  }

  // ------------------------------------------------------------ helpers

  private async conferenceDto(conferenceId: string, role: ConferenceRole): Promise<ConferenceDto> {
    const [conference, members] = await Promise.all([
      this.conferences.findConference(conferenceId),
      this.conferences.memberEmails([conferenceId]),
    ]);
    if (!conference) throw new Error(`Conference ${conferenceId} vanished`);
    return toConferenceDto(conference, members.get(conferenceId) ?? [], role);
  }

  private async groupDto(groupId: string, role: ConferenceRole): Promise<ConferenceGroupDto> {
    const group = await this.conferences.findGroup(groupId);
    if (!group) throw new Error(`Group ${groupId} vanished`);
    return toGroupDto(group, role);
  }

  private async cleanGroupName(
    conferenceId: string,
    name: string,
    exceptId?: string,
  ): Promise<string> {
    const trimmed = name.trim();
    if (!trimmed) throw invalid('Tên nhóm không được để trống.');
    if (await this.conferences.groupNameTaken(conferenceId, trimmed, exceptId)) {
      throw conflict('GROUP_NAME_TAKEN', `Đã có nhóm tên “${trimmed}”.`);
    }
    return trimmed;
  }

  /** Another request may take the name between the check and the write. */
  private async withUniqueName<T>(name: string, write: () => Promise<T>): Promise<T> {
    try {
      return await write();
    } catch (error) {
      if (isUniqueViolation(error)) throw conflict('GROUP_NAME_TAKEN', `Đã có nhóm tên “${name}”.`);
      throw error;
    }
  }
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Checks what the request DTO cannot, with messages the user can act on. */
export function cleanSettings(input: ConferenceSettingsRequestDto): ConferenceSettings {
  const name = input.name.trim();
  if (!name) throw invalid('Tên hội nghị không được để trống.');

  const rawPages = input.maxPages;
  const maxPages =
    rawPages === null || rawPages === undefined || rawPages === '' || rawPages === 0
      ? null
      : Math.floor(Number(rawPages));
  if (maxPages !== null && (!Number.isFinite(maxPages) || maxPages < 1 || maxPages > 10_000)) {
    throw invalid('Số trang tối đa phải là số nguyên dương.');
  }

  const deadline = input.deadline?.trim() || null;
  if (
    deadline !== null &&
    (!DATE.test(deadline) ||
      Number.isNaN(Date.parse(`${deadline}T00:00:00Z`)) ||
      new Date(`${deadline}T00:00:00Z`).toISOString().slice(0, 10) !== deadline)
  ) {
    throw invalid('Hạn nộp không hợp lệ.');
  }

  return {
    name,
    description: input.description?.trim() ?? '',
    website: input.website?.trim() ?? '',
    deadline,
    maxPages,
    templateId: input.templateId?.trim() || 'article',
    templateName: input.templateName?.trim() || 'Template riêng',
    templateContent: input.templateContent ?? '',
  };
}
