import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { AdminService } from '../../src/modules/admin/admin.service';
import { AccountOrmEntity } from '../../src/database/entities/account.orm-entity';
import {
  AdminRepository,
  type AccountFilter,
  type AdminActionCommand,
  type AuditPage,
  type PasswordResetCommand,
  type PasswordResetResult,
  type SessionRevocationResult,
  type StatusChangeCommand,
  type StatusChangeResult,
} from '../../src/modules/admin/admin.repository';
import { TokenService } from '../../src/modules/auth/token.service';
import { ApiException } from '../../src/shared/http/api-exception';
import { encodeAuditCursor } from '../../src/modules/admin/audit-cursor';
import type { BanList } from '../../src/modules/admin/ban-list';

// Both ids contain hex letters so that uppercasing them changes the string.
const ADMIN_ID = 'a1b2c3d4-1111-4111-8111-111111111111';
const TARGET_ID = 'e5f6a7b8-2222-4222-8222-222222222222';

/** Public method surface of the repository; its private DataSource is excluded. */
type AdminRepositoryContract = Pick<AdminRepository, keyof AdminRepository>;

function account(overrides: Partial<AccountOrmEntity> = {}): AccountOrmEntity {
  return {
    id: TARGET_ID,
    email: 'target@example.com',
    passwordHash: 'not-returned',
    firstName: 'Target',
    lastName: 'User',
    role: 'user',
    status: 'active',
    bannedAt: null,
    bannedUntil: null,
    banReason: null,
    lastLoginAt: null,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-01T00:00:00.000Z'),
    ...overrides,
  };
}

const admin = account({ id: ADMIN_ID, email: 'admin@example.com', role: 'admin' });

class FakeAdminRepository implements AdminRepositoryContract {
  accounts: AccountOrmEntity[] = [];
  page: AuditPage = { entries: [], nextCursor: null };
  knownIds = new Set<string>([TARGET_ID, ADMIN_ID]);
  lastStatusChange?: StatusChangeCommand;
  lastPasswordReset?: PasswordResetCommand;
  lastRevocation?: AdminActionCommand;
  lastAuditQuery?: { limit: number; cursor: unknown };
  lastFilter?: AccountFilter;

  statistics(): Promise<never> {
    throw new Error('not used');
  }

  listAccounts(filter: AccountFilter): Promise<AccountOrmEntity[]> {
    this.lastFilter = filter;
    return Promise.resolve(this.accounts);
  }

  changeAccountStatus(command: StatusChangeCommand): Promise<StatusChangeResult> {
    this.lastStatusChange = command;
    if (!this.knownIds.has(command.targetId)) return Promise.resolve({ kind: 'unknownAccount' });
    return Promise.resolve({
      kind: 'changed',
      account: account({ id: command.targetId }),
      sessionsRevoked: 2,
    });
  }

  revokeAllSessions(command: AdminActionCommand): Promise<SessionRevocationResult> {
    this.lastRevocation = command;
    if (!this.knownIds.has(command.targetId)) return Promise.resolve({ kind: 'unknownAccount' });
    return Promise.resolve({ kind: 'revoked', account: account(), sessionsRevoked: 1 });
  }

  createPasswordReset(command: PasswordResetCommand): Promise<PasswordResetResult> {
    this.lastPasswordReset = command;
    if (!this.knownIds.has(command.targetId)) return Promise.resolve({ kind: 'unknownAccount' });
    return Promise.resolve({ kind: 'created', account: account() });
  }

  listAuditEvents(input: { limit: number; cursor: unknown }): Promise<AuditPage> {
    this.lastAuditQuery = input;
    return Promise.resolve(this.page);
  }
}

function buildService(returnResetUrl = false): {
  service: AdminService;
  repository: FakeAdminRepository;
  banList: { add: jest.Mock; remove: jest.Mock };
} {
  const values: Record<string, unknown> = {
    'jwt.accessTtlSeconds': 900,
    'jwt.passwordResetTtlMinutes': 30,
    frontendUrl: 'http://localhost:5173',
    returnPasswordResetUrl: returnResetUrl,
  };
  const config = {
    get: <T>(key: string): T | undefined => values[key] as T | undefined,
    getOrThrow: <T>(key: string): T => {
      if (!(key in values)) throw new Error(`Missing ${key}`);
      return values[key] as T;
    },
  } as ConfigService;

  const repository = new FakeAdminRepository();
  const banList = { add: jest.fn(), remove: jest.fn() };
  return {
    repository,
    banList,
    service: new AdminService(
      repository as unknown as AdminRepository,
      new TokenService(new JwtService(), config),
      config,
      banList as unknown as BanList,
    ),
  };
}

async function expectApiError(promise: Promise<unknown>): Promise<ApiException> {
  try {
    await promise;
  } catch (error: unknown) {
    if (error instanceof ApiException) return error;
    throw error;
  }
  throw new Error('Expected the operation to be rejected');
}

describe('AdminService', () => {
  describe('listUsers', () => {
    it('reports an elapsed timed ban as active and hides its ban fields', async () => {
      const { service, repository } = buildService();
      repository.accounts = [
        account({
          status: 'banned',
          bannedAt: new Date('2026-02-01T00:00:00.000Z'),
          bannedUntil: new Date('2026-02-02T00:00:00.000Z'),
          banReason: 'Spam',
        }),
      ];

      const { users } = await service.listUsers({});

      expect(users[0]).toEqual({
        id: TARGET_ID,
        firstName: 'Target',
        lastName: 'User',
        email: 'target@example.com',
        role: 'user',
        status: 'active',
        createdAt: '2026-01-01T00:00:00.000Z',
      });
    });

    it('keeps an open-ended ban visible with its reason', async () => {
      const { service, repository } = buildService();
      repository.accounts = [
        account({
          status: 'banned',
          bannedAt: new Date('2026-02-01T00:00:00.000Z'),
          banReason: 'Abuse',
        }),
      ];

      const { users } = await service.listUsers({ status: 'banned' });

      expect(users[0]).toMatchObject({
        status: 'banned',
        bannedAt: '2026-02-01T00:00:00.000Z',
        banReason: 'Abuse',
      });
      expect(repository.lastFilter).toMatchObject({ status: 'banned', limit: 200 });
    });
  });

  describe('setUserStatus', () => {
    it('refuses to ban the calling administrator', async () => {
      const { service } = buildService();

      const error = await expectApiError(
        service.setUserStatus(admin, ADMIN_ID, { status: 'banned' }, {}),
      );

      expect(error.code).toBe('ACCOUNT_STATE_CONFLICT');
      expect(error.getStatus()).toBe(409);
    });

    // Regression: Postgres matches uuids case-insensitively, so a raw string
    // comparison let an uppercased own id bypass the self-ban check.
    it('refuses to ban the calling administrator addressed by an uppercased id', async () => {
      const { service, repository } = buildService();

      const error = await expectApiError(
        service.setUserStatus(admin, ADMIN_ID.toUpperCase(), { status: 'banned' }, {}),
      );

      expect(error.code).toBe('ACCOUNT_STATE_CONFLICT');
      expect(repository.lastStatusChange).toBeUndefined();
    });

    it('passes a lowercased id to the repository', async () => {
      const { service, repository } = buildService();

      await service.setUserStatus(admin, TARGET_ID.toUpperCase(), { status: 'banned' }, {});

      expect(repository.lastStatusChange?.targetId).toBe(TARGET_ID);
    });

    it('publishes a ban for as long as tokens issued before it can live', async () => {
      const { service, banList } = buildService();

      await service.setUserStatus(admin, TARGET_ID, { status: 'banned' }, {});

      expect(banList.add).toHaveBeenCalledWith(TARGET_ID, 900);
    });

    it('lets a short timed ban key lapse with the ban', async () => {
      const { service, banList } = buildService();
      const bannedUntil = new Date(Date.now() + 120_000).toISOString();

      await service.setUserStatus(admin, TARGET_ID, { status: 'banned', bannedUntil }, {});

      const [, ttl] = banList.add.mock.calls[0] as [string, number];
      expect(ttl).toBeGreaterThan(110);
      expect(ttl).toBeLessThanOrEqual(120);
    });

    it('clears the published ban when unbanning', async () => {
      const { service, banList } = buildService();

      await service.setUserStatus(admin, TARGET_ID, { status: 'active' }, {});

      expect(banList.remove).toHaveBeenCalledWith(TARGET_ID);
      expect(banList.add).not.toHaveBeenCalled();
    });

    it('does not publish a ban for an unknown account', async () => {
      const { service, repository, banList } = buildService();
      repository.knownIds.delete(TARGET_ID);

      await expectApiError(service.setUserStatus(admin, TARGET_ID, { status: 'banned' }, {}));

      expect(banList.add).not.toHaveBeenCalled();
    });

    it('lets an administrator unban themselves', async () => {
      const { service, repository } = buildService();

      await service.setUserStatus(admin, ADMIN_ID, { status: 'active' }, {});

      expect(repository.lastStatusChange).toMatchObject({ targetId: ADMIN_ID, status: 'active' });
    });

    it('rejects a bannedUntil that has already passed', async () => {
      const { service } = buildService();

      const error = await expectApiError(
        service.setUserStatus(
          admin,
          TARGET_ID,
          { status: 'banned', bannedUntil: '2020-01-01T00:00:00.000Z' },
          {},
        ),
      );

      expect(error.code).toBe('VALIDATION_FAILED');
      expect(error.getStatus()).toBe(400);
    });

    it('rejects bannedUntil when the account is being unbanned', async () => {
      const { service } = buildService();

      const error = await expectApiError(
        service.setUserStatus(
          admin,
          TARGET_ID,
          { status: 'active', bannedUntil: '2099-01-01T00:00:00.000Z' },
          {},
        ),
      );

      expect(error.code).toBe('VALIDATION_FAILED');
    });

    it('normalizes a blank reason to null', async () => {
      const { service, repository } = buildService();

      await service.setUserStatus(admin, TARGET_ID, { status: 'banned', reason: '   ' }, {});

      expect(repository.lastStatusChange?.reason).toBeNull();
    });

    it.each([
      ['an unknown account', '33333333-3333-4333-8333-333333333333'],
      ['a malformed id', 'not-a-uuid'],
    ])('answers 404 for %s', async (_case, userId) => {
      const { service } = buildService();

      const error = await expectApiError(
        service.setUserStatus(admin, userId, { status: 'banned' }, {}),
      );

      expect(error.code).toBe('USER_NOT_FOUND');
      expect(error.getStatus()).toBe(404);
    });
  });

  describe('requestPasswordReset', () => {
    it('stores only the token hash and withholds the reset url by default', async () => {
      const { service, repository } = buildService();

      const response = await service.requestPasswordReset(admin, TARGET_ID, {});

      expect(Object.keys(response).sort()).toEqual(['expiresAt', 'sentTo']);
      expect(response.sentTo).toBe('target@example.com');
      expect(response.expiresAt).toBe(repository.lastPasswordReset?.expiresAt.toISOString());
      expect(repository.lastPasswordReset?.tokenHash).toHaveLength(64);
      expect(repository.lastPasswordReset?.actor.id).toBe(ADMIN_ID);
    });

    it('exposes the reset url when the development flag is on', async () => {
      const { service } = buildService(true);

      const response = await service.requestPasswordReset(admin, TARGET_ID, {});

      expect(response.resetUrl).toContain('http://localhost:5173/reset-password?token=');
    });
  });

  describe('revokeSessions', () => {
    it('records the acting administrator', async () => {
      const { service, repository } = buildService();

      const response = await service.revokeSessions(admin, TARGET_ID, { requestId: 'req-1' });

      expect(response).toEqual({});
      expect(repository.lastRevocation).toMatchObject({
        targetId: TARGET_ID,
        context: { requestId: 'req-1' },
      });
    });

    it('normalizes an uppercased id before reaching the repository', async () => {
      const { service, repository } = buildService();

      await service.revokeSessions(admin, TARGET_ID.toUpperCase(), {});

      expect(repository.lastRevocation?.targetId).toBe(TARGET_ID);
    });
  });

  describe('listAuditLogs', () => {
    it('renders detail as text and exposes the next cursor', async () => {
      const { service, repository } = buildService();
      const nextCursor = {
        createdAt: '2026-03-01T12:00:00.000731Z',
        id: '44444444-4444-4444-8444-444444444444',
      };
      repository.page = {
        entries: [
          {
            id: '44444444-4444-4444-8444-444444444444',
            action: 'account.banned',
            actorName: 'Admin User',
            actorEmail: 'admin@example.com',
            targetUserId: TARGET_ID,
            targetName: 'Target User',
            targetEmail: 'target@example.com',
            detail: { reason: 'Spam', sessionsRevoked: 3 },
            createdAt: new Date('2026-03-01T12:00:00.000Z'),
          },
        ],
        nextCursor,
      };

      const result = await service.listAuditLogs({ limit: 1 });

      expect(result.logs[0]).toEqual({
        id: '44444444-4444-4444-8444-444444444444',
        action: 'account.banned',
        actorName: 'Admin User',
        actorEmail: 'admin@example.com',
        targetUserId: TARGET_ID,
        targetName: 'Target User',
        targetEmail: 'target@example.com',
        detail: 'Spam; 3 session(s) revoked',
        createdAt: '2026-03-01T12:00:00.000Z',
      });
      expect(result.nextCursor).toBe(encodeAuditCursor(nextCursor));
    });

    it('substitutes placeholders when an audited account is gone', async () => {
      const { service, repository } = buildService();
      repository.page = {
        entries: [
          {
            id: '55555555-5555-4555-8555-555555555555',
            action: 'sessions.revoked',
            actorName: null,
            actorEmail: null,
            targetUserId: null,
            targetName: null,
            targetEmail: null,
            detail: {},
            createdAt: new Date('2026-03-02T12:00:00.000Z'),
          },
        ],
        nextCursor: null,
      };

      const result = await service.listAuditLogs({ limit: 50 });

      expect(result.logs[0]).toMatchObject({
        actorName: 'Deleted account',
        actorEmail: 'unknown@invalid',
        targetUserId: '',
      });
      expect(result.logs[0].detail).toBeUndefined();
      expect(result.nextCursor).toBeUndefined();
    });

    it('rejects a malformed cursor instead of silently restarting the page', async () => {
      const { service } = buildService();

      const error = await expectApiError(service.listAuditLogs({ limit: 50, cursor: 'bogus' }));

      expect(error.code).toBe('VALIDATION_FAILED');
      expect(error.getStatus()).toBe(400);
    });

    it('passes a decoded cursor through to the repository with microseconds intact', async () => {
      const { service, repository } = buildService();
      const cursor = {
        createdAt: '2026-03-01T12:00:00.500900Z',
        id: '44444444-4444-4444-8444-444444444444',
      };

      await service.listAuditLogs({ limit: 10, cursor: encodeAuditCursor(cursor) });

      expect(repository.lastAuditQuery).toEqual({ limit: 10, cursor });
    });
  });
});
