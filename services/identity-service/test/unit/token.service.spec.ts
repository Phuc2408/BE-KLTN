import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import type { AccountOrmEntity } from '../../src/database/entities/account.orm-entity';
import { TokenService } from '../../src/modules/auth/token.service';

describe('TokenService', () => {
  const values: Record<string, unknown> = {
    'jwt.accessSecret': 'a-test-secret-that-is-longer-than-thirty-two-characters',
    'jwt.accessTtlSeconds': 900,
    'jwt.refreshTtlDays': 30,
    'jwt.passwordResetTtlMinutes': 30,
    'jwt.issuer': 'test-issuer',
    'jwt.audience': 'test-audience',
  };
  const config = {
    getOrThrow<T>(key: string): T {
      if (!(key in values)) throw new Error(`Missing ${key}`);
      return values[key] as T;
    },
  } as ConfigService;
  const service = new TokenService(new JwtService(), config);

  it('issues and verifies an access token', async () => {
    const account: AccountOrmEntity = {
      id: '68bd8cb5-ab3e-4a47-88ac-4879f16af23f',
      studentCode: null, identityFullName: null, identityRoles: ['Student'],
      email: 'user@example.com',
      passwordHash: 'not-returned',
      authProvider: 'local', ftisuIssuer: null, ftisuSubject: null, ftisuRoles: [],
      firstName: 'Test',
      lastName: 'User',
      role: 'user',
      status: 'active',
      bannedAt: null,
      bannedUntil: null,
      banReason: null,
      lastLoginAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    const token = await service.issueAccessToken(account, 'session-id');
    const payload = await service.verifyAccessToken(token);

    expect(payload).toMatchObject({
      sub: account.id,
      email: account.email,
      name: 'Test User',
      role: 'user',
      sid: 'session-id',
      typ: 'access',
    });
    // Local and FTISU use the same explicit academic roles.
    expect(payload.academicRole).toBe('student');
  });

  it.each([
    [['Lecturer'], 'advisor'],
    [['Student'], 'student'],
  ])('carries the academic role of an FTISU account with roles %j', async (roles, expected) => {
    const account = {
      id: '68bd8cb5-ab3e-4a47-88ac-4879f16af23f',
      email: 'ftisu@example.com',
      authProvider: 'ftisu',
      ftisuRoles: roles,
      firstName: 'F',
      lastName: 'T',
      role: 'user',
    } as AccountOrmEntity;

    const payload = await service.verifyAccessToken(
      await service.issueAccessToken(account, 'session-id'),
    );

    expect(payload.academicRole).toBe(expected);
  });

  it('generates opaque tokens and deterministic hashes', () => {
    const token = service.generateOpaqueToken();

    expect(token.length).toBeGreaterThanOrEqual(20);
    expect(service.hashOpaqueToken(token)).toHaveLength(64);
    expect(service.hashOpaqueToken(token)).toBe(service.hashOpaqueToken(token));
  });
});
