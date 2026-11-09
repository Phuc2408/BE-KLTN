import type { AuthenticatedUser } from '../../src/shared/auth/current-user.decorator';
import type {
  ProjectRole,
  ProjectRow,
} from '../../src/modules/projects/interfaces/project.interface';
import type { ProjectsService } from '../../src/modules/projects/projects.service';
import type {
  InvitationRow,
  MemberRow,
  SharingRepository,
} from '../../src/modules/sharing/sharing.repository';
import { SharingService } from '../../src/modules/sharing/sharing.service';
import { ApiException } from '../../src/shared/http';

const PROJECT_ID = 'a1b2c3d4-1111-4111-8111-111111111111';
const MEMBER_ID = 'c3d4e5f6-3333-4333-8333-333333333333';
const INVITEE: AuthenticatedUser = {
  id: 'e5f6a7b8-2222-4222-8222-222222222222',
  name: 'Invitee',
  email: 'invitee@example.com',
};

type FakeRepository = Record<keyof SharingRepository, jest.Mock>;

function member(role: ProjectRole): MemberRow {
  return { userId: MEMBER_ID, name: 'M', email: 'm@example.com', role, joinedAt: new Date() };
}

function invitation(overrides: Partial<InvitationRow> = {}): InvitationRow {
  return {
    id: 'invitation-id',
    projectId: PROJECT_ID,
    projectTitle: 'Thesis',
    email: INVITEE.email,
    role: 'editor',
    status: 'pending',
    invitedByName: 'Owner',
    createdAt: new Date(),
    expiresAt: new Date(),
    ...overrides,
  };
}

function setup(callerRole: ProjectRole): { service: SharingService; repository: FakeRepository } {
  const projects = {
    requireRole(_projectId: string, _userId: string, roles: ProjectRole[]): Promise<ProjectRow> {
      if (!roles.includes(callerRole)) {
        return Promise.reject(new ApiException('PROJECT_FORBIDDEN', 'forbidden', 403));
      }
      return Promise.resolve({ role: callerRole } as ProjectRow);
    },
  };
  const repository: FakeRepository = {
    listMembers: jest.fn().mockResolvedValue([]),
    findMember: jest.fn().mockResolvedValue(member('editor')),
    setMemberRole: jest.fn(),
    removeMember: jest.fn(),
    hasMemberWithEmail: jest.fn().mockResolvedValue(false),
    listInvitations: jest.fn().mockResolvedValue([]),
    upsertInvitation: jest.fn().mockResolvedValue(invitation()),
    revokeInvitation: jest.fn().mockResolvedValue(true),
    findInvitationByTokenHash: jest.fn().mockResolvedValue(invitation()),
    accept: jest.fn().mockResolvedValue(true),
    decline: jest.fn().mockResolvedValue(true),
  };
  return {
    service: new SharingService(
      projects as unknown as ProjectsService,
      repository as unknown as SharingRepository,
    ),
    repository,
  };
}

async function errorCode(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
    return 'NO_ERROR';
  } catch (error) {
    return error instanceof ApiException ? error.code : 'UNEXPECTED_ERROR';
  }
}

describe('SharingService', () => {
  it('lets only the owner manage members and invitations', async () => {
    const { service, repository } = setup('editor');
    const results = await Promise.all([
      errorCode(service.updateMemberRole(PROJECT_ID, 'u', MEMBER_ID, 'viewer')),
      errorCode(service.removeMember(PROJECT_ID, 'u', MEMBER_ID)),
      errorCode(service.listInvitations(PROJECT_ID, 'u')),
      errorCode(service.invite(PROJECT_ID, INVITEE, 'x@example.com', 'viewer')),
      errorCode(service.revokeInvitation(PROJECT_ID, 'u', MEMBER_ID)),
    ]);
    expect(new Set(results)).toEqual(new Set(['PROJECT_FORBIDDEN']));
    expect(repository.upsertInvitation).not.toHaveBeenCalled();
  });

  it('lets any member see the member list', async () => {
    const { service } = setup('viewer');
    expect(await service.listMembers(PROJECT_ID, 'u')).toMatchObject({ currentUserRole: 'viewer' });
  });

  it('never demotes or removes the owner', async () => {
    const { service, repository } = setup('owner');
    repository.findMember.mockResolvedValue(member('owner'));
    expect(await errorCode(service.updateMemberRole(PROJECT_ID, 'u', MEMBER_ID, 'viewer'))).toBe(
      'MEMBER_STATE_CONFLICT',
    );
    expect(await errorCode(service.removeMember(PROJECT_ID, 'u', MEMBER_ID))).toBe(
      'MEMBER_STATE_CONFLICT',
    );
    expect(repository.removeMember).not.toHaveBeenCalled();
  });

  it('refuses to invite someone who is already a member', async () => {
    const { service, repository } = setup('owner');
    repository.hasMemberWithEmail.mockResolvedValue(true);
    expect(await errorCode(service.invite(PROJECT_ID, INVITEE, 'm@example.com', 'editor'))).toBe(
      'MEMBER_ALREADY_EXISTS',
    );
  });

  it('stores only a hash and returns the raw token once in the link', async () => {
    const { service, repository } = setup('owner');
    const created = (await service.invite(PROJECT_ID, INVITEE, 'x@example.com', 'editor')) as {
      inviteUrl: string;
    };
    const token = created.inviteUrl.replace('/invitations/', '');
    const [stored] = repository.upsertInvitation.mock.calls[0] as [{ tokenHash: string }];
    expect(token.length).toBeGreaterThanOrEqual(20);
    expect(stored.tokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(stored.tokenHash).not.toContain(token);
  });

  it('accepts only for the invited email', async () => {
    const { service, repository } = setup('viewer');
    const stranger = { ...INVITEE, email: 'someone@example.com' };
    expect(await errorCode(service.respond('token', stranger, 'accepted'))).toBe(
      'INVITATION_EMAIL_MISMATCH',
    );
    expect(await service.respond('token', INVITEE, 'accepted')).toEqual({
      projectId: PROJECT_ID,
      status: 'accepted',
    });
    expect(repository.accept).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['expired', 'INVITATION_EXPIRED'],
    ['accepted', 'INVITATION_ALREADY_RESOLVED'],
    ['revoked', 'INVITATION_ALREADY_RESOLVED'],
  ] as const)('rejects responding to a %s invitation', async (status, code) => {
    const { service, repository } = setup('viewer');
    repository.findInvitationByTokenHash.mockResolvedValue(invitation({ status }));
    expect(await errorCode(service.respond('token', INVITEE, 'declined'))).toBe(code);
    expect(repository.decline).not.toHaveBeenCalled();
  });

  it('reports a lost race as already resolved', async () => {
    const { service, repository } = setup('viewer');
    repository.accept.mockResolvedValue(false);
    expect(await errorCode(service.respond('token', INVITEE, 'accepted'))).toBe(
      'INVITATION_ALREADY_RESOLVED',
    );
  });
});
