import { randomBytes } from 'node:crypto';
import { HttpStatus, Injectable } from '@nestjs/common';
import type { AuthenticatedUser } from '../../shared/auth/current-user.decorator';
import { ApiException } from '../../shared/http';
import { isUuid } from '../../shared/validation';
import type {
  ConferenceDto,
  ConferenceGroupDto,
  ConferencePerson,
  ConferenceRole,
  ConferenceRow,
  GroupRow,
  PaperRow,
} from './conference.types';
import { ConferencesRepository } from './conferences.repository';
import { normalizeEmail } from './emails';
import { PapersRepository } from './papers.repository';

// Messages are shown to the user as they are, so they are in Vietnamese like the UI.
export const forbidden = (message = 'You do not have permission to do this.'): ApiException =>
  new ApiException('CONFERENCE_FORBIDDEN', message, HttpStatus.FORBIDDEN);
export const notFound = (code: string, message: string): ApiException =>
  new ApiException(code, message, HttpStatus.NOT_FOUND);
export const conflict = (code: string, message: string): ApiException =>
  new ApiException(code, message, HttpStatus.CONFLICT);
export const invalid = (message: string): ApiException =>
  new ApiException('VALIDATION_FAILED', message, HttpStatus.BAD_REQUEST);

export const isUniqueViolation = (error: unknown): boolean =>
  (error as { code?: unknown } | null)?.code === '23505' ||
  (error as { driverError?: { code?: unknown } } | null)?.driverError?.code === '23505';

/** The secret part of a join link: 12 URL-safe characters. */
export const newInviteCode = (): string => randomBytes(9).toString('base64url');
const INVITE_CODE = /^[A-Za-z0-9_-]{6,32}$/;

/** Conference management belongs to Admin; assignment does not grant it. */
export const canRunConferences = (user: AuthenticatedUser): boolean => user.role === 'admin';

/**
 * Review requires the current Lecturer identity role and a live assignment;
 * being the creator does not grant review powers.
 */
export const isAdvisorOf = (
  conference: Pick<ConferenceRow, 'reviewers'>,
  user: AuthenticatedUser,
): boolean =>
  user.academicRole === 'advisor' &&
  conference.reviewers.some((reviewer) => reviewer.email === normalizeEmail(user.email));

/** Lecturer eligibility flag for queries; assignment is matched independently. */
export const advisorIdOf = (user: AuthenticatedUser): string | null =>
  user.academicRole === 'advisor' ? user.id : null;

export const personOf = (user: AuthenticatedUser): ConferencePerson => ({
  id: user.id,
  name: user.name || user.email,
  email: normalizeEmail(user.email),
});

export const conferenceHref = (conferenceId: string): string => `/conferences/${conferenceId}`;
export const paperHref = (paper: Pick<PaperRow, 'id' | 'conferenceId'>): string =>
  `/conferences/${paper.conferenceId}/papers/${paper.id}`;

/** Admin receives invitation codes; reviewers and students do not. */
export function toConferenceDto(
  row: ConferenceRow,
  memberEmails: string[],
  role: ConferenceRole,
): ConferenceDto {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    website: row.website,
    deadline: row.deadline,
    maxPages: row.maxPages,
    templateId: row.templateId,
    templateName: row.templateName,
    templateContent: row.templateContent,
    inviteCode: role === 'admin' ? row.inviteCode : null,
    advisor: { id: row.advisorId, name: row.advisorName, email: row.advisorEmail },
    createdBy: { id: row.advisorId, name: row.advisorName, email: row.advisorEmail },
    reviewers: row.reviewers,
    memberEmails,
    createdAt: row.createdAt.toISOString(),
  };
}

export function toGroupDto(row: GroupRow, role: ConferenceRole): ConferenceGroupDto {
  return {
    id: row.id,
    conferenceId: row.conferenceId,
    name: row.name,
    memberEmails: row.memberEmails,
    inviteCode: role === 'admin' ? row.inviteCode : null,
    createdAt: row.createdAt.toISOString(),
  };
}

/** The advisor sees every paper; a student only their own group's. */
export const canSeePaper = (
  paper: Pick<PaperRow, 'memberEmails'>,
  role: ConferenceRole,
  user: AuthenticatedUser,
): boolean => role !== 'student' || paper.memberEmails.includes(normalizeEmail(user.email));

/**
 * Who the caller is in a conference, group or paper. An unknown id answers
 * 404 and a conference the caller is not in 403, as the frontend expects.
 */
@Injectable()
export class ConferenceAccess {
  constructor(
    private readonly conferences: ConferencesRepository,
    private readonly papers: PapersRepository,
  ) {}

  async roleIn(conference: ConferenceRow, user: AuthenticatedUser): Promise<ConferenceRole | null> {
    if (canRunConferences(user)) return 'admin';
    if (isAdvisorOf(conference, user)) return 'advisor';
    const member = await this.conferences.isMember(conference.id, normalizeEmail(user.email));
    return member ? 'student' : null;
  }

  async requireConference(
    conferenceId: string,
    user: AuthenticatedUser,
  ): Promise<{ conference: ConferenceRow; role: ConferenceRole }> {
    const conference = isUuid(conferenceId)
      ? await this.conferences.findConference(conferenceId)
      : null;
    if (!conference) throw notFound('CONFERENCE_NOT_FOUND', 'Conference not found.');
    const role = await this.roleIn(conference, user);
    if (!role) throw forbidden('You are not in this conference.');
    return { conference, role };
  }

  async requireAdvisor(
    conferenceId: string,
    user: AuthenticatedUser,
    message: string,
  ): Promise<ConferenceRow> {
    const { conference, role } = await this.requireConference(conferenceId, user);
    if (role !== 'advisor') throw forbidden(message);
    return conference;
  }

  async requireManager(
    conferenceId: string,
    user: AuthenticatedUser,
    message: string,
  ): Promise<ConferenceRow> {
    if (!canRunConferences(user)) throw forbidden(message);
    return (await this.requireConference(conferenceId, user)).conference;
  }

  /** The advisor, or a member of the group, reaches it. */
  async requireGroup(
    conferenceId: string,
    groupId: string,
    user: AuthenticatedUser,
  ): Promise<{ conference: ConferenceRow; group: GroupRow; role: ConferenceRole }> {
    const { conference, role } = await this.requireConference(conferenceId, user);
    const group = isUuid(groupId) ? await this.conferences.findGroup(groupId) : null;
    if (!group || group.conferenceId !== conference.id) {
      throw notFound('GROUP_NOT_FOUND', 'Group not found.');
    }
    if (role === 'student' && !group.memberEmails.includes(normalizeEmail(user.email))) {
      throw forbidden('You are not in this group.');
    }
    return { conference, group, role };
  }

  async requirePaper(
    paperId: string,
    user: AuthenticatedUser,
  ): Promise<{ conference: ConferenceRow; paper: PaperRow; role: ConferenceRole }> {
    const paper = isUuid(paperId) ? await this.papers.findPaper(paperId) : null;
    if (!paper) throw notFound('PAPER_NOT_FOUND', 'Paper not found.');
    const { conference, role } = await this.requireConference(paper.conferenceId, user);
    if (!canSeePaper(paper, role, user)) throw forbidden('This paper belongs to another group.');
    return { conference, paper, role };
  }

  /** A join code is either the conference's or one of its groups'. */
  async findInvite(code: string): Promise<{ conference: ConferenceRow; group: GroupRow | null }> {
    const group = INVITE_CODE.test(code) ? await this.conferences.findGroupByInvite(code) : null;
    const conference = group
      ? await this.conferences.findConference(group.conferenceId)
      : INVITE_CODE.test(code)
        ? await this.conferences.findConferenceByInvite(code)
        : null;
    if (!conference) {
      throw notFound('INVITE_NOT_FOUND', 'The invite link is invalid or was replaced.');
    }
    return { conference, group };
  }
}
