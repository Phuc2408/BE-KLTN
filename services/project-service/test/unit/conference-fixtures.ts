import type { AuthenticatedUser } from '../../src/shared/auth/current-user.decorator';
import { ApiException } from '../../src/shared/http';
import { ConferenceAccess } from '../../src/modules/conferences/conference-access';
import type {
  ConferenceRow,
  GroupRow,
  PaperDto,
  PaperRow,
} from '../../src/modules/conferences/conference.types';
import type { ConferencesRepository } from '../../src/modules/conferences/conferences.repository';
import type { NotificationsService } from '../../src/modules/conferences/notifications.service';
import type { PapersRepository } from '../../src/modules/conferences/papers.repository';
import type { AssetStorage } from '../../src/modules/projects/asset-storage';

export const CONFERENCE_ID = 'c0000000-0000-4000-8000-000000000001';
export const GROUP_ID = 'c0000000-0000-4000-8000-000000000002';
export const OTHER_GROUP_ID = 'c0000000-0000-4000-8000-000000000003';
export const PAPER_ID = 'c0000000-0000-4000-8000-000000000004';
export const PROJECT_ID = 'c0000000-0000-4000-8000-000000000005';
export const VERSION_ID = 'c0000000-0000-4000-8000-000000000006';

export const ADVISOR: AuthenticatedUser = {
  id: 'a0000000-0000-4000-8000-000000000001',
  name: 'Cô Lan',
  email: 'lan@uit.edu.vn',
  role: 'user',
  academicRole: 'advisor',
};
export const ADMIN: AuthenticatedUser = { ...ADVISOR, role: 'admin', academicRole: undefined };
export const STUDENT: AuthenticatedUser = {
  id: 'a0000000-0000-4000-8000-000000000002',
  name: 'An',
  email: 'an@example.com',
  role: 'user',
};
export const CLASSMATE: AuthenticatedUser = {
  id: 'a0000000-0000-4000-8000-000000000003',
  name: 'Bình',
  email: 'binh@example.com',
  role: 'user',
};
export const OUTSIDER: AuthenticatedUser = {
  id: 'a0000000-0000-4000-8000-000000000004',
  name: 'Chi',
  email: 'chi@example.com',
  role: 'user',
};

export function conferenceRow(overrides: Partial<ConferenceRow> = {}): ConferenceRow {
  return {
    id: CONFERENCE_ID,
    name: 'RIVF 2026',
    description: '',
    website: '',
    deadline: null,
    maxPages: null,
    templateId: 'ieee',
    templateName: 'IEEE',
    templateContent: '',
    inviteCode: 'conferenceCode',
    advisorId: ADVISOR.id,
    advisorName: ADVISOR.name,
    advisorEmail: ADVISOR.email,
    reviewers: [{ email: ADVISOR.email, accountId: ADVISOR.id, name: ADVISOR.name }],
    createdAt: new Date('2026-01-01T00:00:00Z'),
    ...overrides,
  };
}

export function groupRow(overrides: Partial<GroupRow> = {}): GroupRow {
  return {
    id: GROUP_ID,
    conferenceId: CONFERENCE_ID,
    name: 'Nhóm 1',
    inviteCode: 'groupCode123',
    memberEmails: [STUDENT.email],
    createdAt: new Date('2026-01-02T00:00:00Z'),
    ...overrides,
  };
}

export function paperRow(overrides: Partial<PaperRow> = {}): PaperRow {
  return {
    id: PAPER_ID,
    conferenceId: CONFERENCE_ID,
    groupId: GROUP_ID,
    projectId: PROJECT_ID,
    title: 'Bài báo',
    groupName: 'Nhóm 1',
    memberEmails: [STUDENT.email],
    status: 'draft',
    approvedVersionId: null,
    createdAt: new Date('2026-01-03T00:00:00Z'),
    updatedAt: new Date('2026-01-03T00:00:00Z'),
    ...overrides,
  };
}

export function paperDto(row: PaperRow, overrides: Partial<PaperDto> = {}): PaperDto {
  return {
    ...row,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    versions: [],
    comments: [],
    history: [],
    reviews: [],
    externalSubmissions: [],
    ...overrides,
  };
}

export type Fake<T> = { [K in keyof T]: jest.Mock };

export interface World {
  conferences: Fake<ConferencesRepository>;
  papers: Fake<PapersRepository>;
  notifications: Fake<Pick<NotificationsService, 'notify'>>;
  storage: Fake<Pick<AssetStorage, 'put' | 'get' | 'remove'>>;
  access: ConferenceAccess;
}

/**
 * Fake repositories for one conference: the advisor, `members` as students,
 * and `groups`. `ConferenceAccess` is the real one, reading those fakes.
 */
export function world(
  options: {
    conference?: ConferenceRow;
    members?: string[];
    groups?: GroupRow[];
    paper?: PaperRow | null;
  } = {},
): World {
  const conference = options.conference ?? conferenceRow();
  const members = options.members ?? [STUDENT.email, CLASSMATE.email];
  const groups = options.groups ?? [groupRow()];
  const paper = options.paper === undefined ? paperRow() : options.paper;

  const conferences = {
    findConference: jest.fn((id: string) =>
      Promise.resolve(id === conference.id ? conference : null),
    ),
    findConferenceByInvite: jest.fn((code: string) =>
      Promise.resolve(code === conference.inviteCode ? conference : null),
    ),
    listForUser: jest.fn().mockResolvedValue([conference]),
    memberEmails: jest.fn().mockResolvedValue(new Map([[conference.id, members]])),
    isMember: jest.fn((_id: string, email: string) => Promise.resolve(members.includes(email))),
    create: jest.fn().mockResolvedValue(conference.id),
    update: jest.fn(),
    replaceReviewers: jest.fn(),
    setInviteCode: jest.fn(),
    delete: jest.fn(),
    replaceMembers: jest.fn((_id: string, emails: string[]) =>
      Promise.resolve(emails.filter((email) => !members.includes(email))),
    ),
    addMembers: jest.fn().mockResolvedValue([]),
    listGroups: jest.fn().mockResolvedValue(groups),
    findGroup: jest.fn((id: string) =>
      Promise.resolve(groups.find((group) => group.id === id) ?? null),
    ),
    findGroupByInvite: jest.fn((code: string) =>
      Promise.resolve(groups.find((group) => group.inviteCode === code) ?? null),
    ),
    groupOfMember: jest.fn((_id: string, email: string) =>
      Promise.resolve(groups.find((group) => group.memberEmails.includes(email)) ?? null),
    ),
    groupIdsOf: jest.fn().mockResolvedValue(new Map()),
    groupNamesOf: jest.fn((_id: string, emails: string[]) =>
      Promise.resolve(
        new Map(
          groups.flatMap((group) =>
            group.memberEmails
              .filter((email) => emails.includes(email))
              .map((email): [string, string] => [email, group.name]),
          ),
        ),
      ),
    ),
    ungroupedEmails: jest.fn().mockResolvedValue([]),
    groupNameTaken: jest.fn().mockResolvedValue(false),
    createGroup: jest.fn().mockResolvedValue(GROUP_ID),
    renameGroup: jest.fn(),
    deleteGroup: jest.fn(),
    setGroupInviteCode: jest.fn(),
    addGroupMembers: jest.fn(),
    removeGroupMember: jest.fn(),
    paperCountInGroup: jest.fn().mockResolvedValue(0),
  } as Fake<ConferencesRepository>;

  const papers = {
    listPapers: jest.fn().mockResolvedValue(paper ? [paper] : []),
    statusesIn: jest.fn().mockResolvedValue([]),
    findPaper: jest.fn((id: string) => Promise.resolve(paper && id === paper.id ? paper : null)),
    findPaperByProject: jest.fn().mockResolvedValue(paper),
    toDtos: jest.fn((rows: PaperRow[]) => Promise.resolve(rows.map((row) => paperDto(row)))),
    create: jest.fn().mockResolvedValue(PAPER_ID),
    isProjectAttached: jest.fn().mockResolvedValue(false),
    rename: jest.fn(),
    delete: jest.fn().mockResolvedValue(['file-1']),
    fileIdsInConference: jest.fn().mockResolvedValue([]),
    addVersion: jest.fn().mockResolvedValue(1),
    findVersion: jest.fn().mockResolvedValue({ id: VERSION_ID, number: 1, fileName: 'v1.pdf' }),
    addComment: jest.fn(),
    findComment: jest.fn(),
    setCommentResolved: jest.fn(),
    deleteComment: jest.fn(),
    findAttachment: jest.fn(),
    changeStatus: jest.fn(),
    recordReview: jest.fn(),
    confirmExternalSubmission: jest.fn().mockResolvedValue(true),
    linksFor: jest.fn().mockResolvedValue([]),
  } as Fake<PapersRepository>;

  return {
    conferences,
    papers,
    notifications: { notify: jest.fn() },
    storage: { put: jest.fn(), get: jest.fn(), remove: jest.fn() },
    access: new ConferenceAccess(
      conferences as unknown as ConferencesRepository,
      papers as unknown as PapersRepository,
    ),
  };
}

export async function errorCode(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
    return 'NO_ERROR';
  } catch (error) {
    return error instanceof ApiException ? error.code : 'UNEXPECTED_ERROR';
  }
}

/** Who the first notification went to; jest mocks record their calls untyped. */
export const firstRecipients = (state: World): string[] =>
  (state.notifications.notify.mock.calls[0] as Parameters<NotificationsService['notify']>)[0];

/** The storage key of the first file put away. */
export const firstStoredId = (state: World): string =>
  (state.storage.put.mock.calls[0] as Parameters<AssetStorage['put']>)[0];
