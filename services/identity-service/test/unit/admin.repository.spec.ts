import type { AccountOrmEntity } from '../../src/database/entities/account.orm-entity';
import { resolveBannedAt } from '../../src/modules/admin/admin.repository';

describe('resolveBannedAt', () => {
  const now = new Date('2026-09-15T08:00:00.000Z');
  const earlierBanStart = new Date('2026-03-01T00:00:00.000Z');

  function account(overrides: Partial<AccountOrmEntity>): AccountOrmEntity {
    return {
      id: '22222222-2222-4222-8222-222222222222',
      studentCode: null, identityFullName: null, identityRoles: ['Student'],
      email: 'target@example.com',
      passwordHash: 'not-returned',
      authProvider: 'local', ftisuIssuer: null, ftisuSubject: null, ftisuRoles: [],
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

  it('starts a ban now for an active account', () => {
    expect(resolveBannedAt(account({}), 'banned', now)).toBe(now);
  });

  it('keeps the original start when re-banning an account that is still banned', () => {
    const stillBanned = account({
      status: 'banned',
      bannedAt: earlierBanStart,
      bannedUntil: new Date('2027-01-01T00:00:00.000Z'),
    });

    expect(resolveBannedAt(stillBanned, 'banned', now)).toBe(earlierBanStart);
  });

  it('keeps the original start for an open-ended ban', () => {
    const openEnded = account({ status: 'banned', bannedAt: earlierBanStart });

    expect(resolveBannedAt(openEnded, 'banned', now)).toBe(earlierBanStart);
  });

  // Regression: a lapsed timed ban performs no write, so `banned_at` is stale.
  it('starts a fresh ban when the previous timed ban has lapsed', () => {
    const lapsed = account({
      status: 'banned',
      bannedAt: earlierBanStart,
      bannedUntil: new Date('2026-04-01T00:00:00.000Z'),
    });

    expect(resolveBannedAt(lapsed, 'banned', now)).toBe(now);
  });

  it('falls back to now for a banned row that predates banned_at', () => {
    const legacy = account({ status: 'banned', bannedAt: null });

    expect(resolveBannedAt(legacy, 'banned', now)).toBe(now);
  });

  it('clears the start when unbanning', () => {
    const banned = account({ status: 'banned', bannedAt: earlierBanStart });

    expect(resolveBannedAt(banned, 'active', now)).toBeNull();
  });
});
