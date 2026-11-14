import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { DataSource, IsNull } from 'typeorm';
import { AccountOrmEntity, isAccountBanned } from '../../database/entities/account.orm-entity';
import { AuditEventOrmEntity } from '../../database/entities/audit-event.orm-entity';
import { PasswordResetTokenOrmEntity } from '../../database/entities/password-reset-token.orm-entity';
import { RefreshSessionOrmEntity } from '../../database/entities/refresh-session.orm-entity';
import type { ClientContext } from '../../shared/http/client-context';

export interface NewRefreshSession {
  id: string;
  familyId: string;
  accountId: string;
  tokenHash: string;
  expiresAt: Date;
  context: ClientContext;
  scope?: string;
}

export type RotatedRefreshSession = Omit<NewRefreshSession, 'familyId' | 'accountId'>;

export type RefreshRotationResult =
  | { kind: 'rotated'; account: AccountOrmEntity; sessionId: string; scope: string }
  | { kind: 'invalid' }
  | { kind: 'reused' }
  | { kind: 'banned'; bannedUntil: Date | null };

@Injectable()
export class AuthRepository {
  constructor(private readonly dataSource: DataSource) {}

  async findAccountByEmail(email: string): Promise<AccountOrmEntity | null> {
    return this.dataSource.getRepository(AccountOrmEntity).findOneBy({ email });
  }

  async findAccountById(id: string): Promise<AccountOrmEntity | null> {
    return this.dataSource.getRepository(AccountOrmEntity).findOneBy({ id });
  }

  async createAccount(input: {
    email: string;
    passwordHash: string;
    firstName: string;
    lastName: string;
    studentCode?: string;
    identityFullName?: string;
  }): Promise<AccountOrmEntity | null> {
    const repository = this.dataSource.getRepository(AccountOrmEntity);
    try {
      return await repository.save(
        repository.create({ ...input, role: 'user', identityRoles: ['Student'] }),
      );
    } catch (error: unknown) {
      if (isUniqueViolation(error)) return null;
      throw error;
    }
  }

  async recordLogin(accountId: string, at: Date): Promise<void> {
    await this.dataSource.getRepository(AccountOrmEntity).update(accountId, { lastLoginAt: at });
  }

  async createRefreshSession(input: NewRefreshSession): Promise<void> {
    const repository = this.dataSource.getRepository(RefreshSessionOrmEntity);
    await repository.save(
      repository.create({
        id: input.id,
        familyId: input.familyId,
        accountId: input.accountId,
        tokenHash: input.tokenHash,
        scope: input.scope ?? 'openid profile email',
        expiresAt: input.expiresAt,
        ipAddress: input.context.ipAddress?.slice(0, 64) ?? null,
        userAgent: input.context.userAgent?.slice(0, 500) ?? null,
      }),
    );
  }

  /**
   * Rotation is single-use: presenting an already-rotated token means the token
   * leaked, so the whole family is revoked instead of issuing a new pair.
   */
  async rotateRefreshSession(input: {
    currentTokenHash: string;
    next: RotatedRefreshSession;
    now: Date;
  }): Promise<RefreshRotationResult> {
    return this.dataSource.transaction(async (manager) => {
      const sessions = manager.getRepository(RefreshSessionOrmEntity);
      // All account/session writers (ban, password change, explicit FTISU link)
      // lock account first. Do not hold a session row while waiting for it.
      const hint = await sessions.findOneBy({ tokenHash: input.currentTokenHash });
      if (!hint) return { kind: 'invalid' };
      const accounts = manager.getRepository(AccountOrmEntity);
      const account = await accounts.findOne({
        where: { id: hint.accountId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!account) return { kind: 'invalid' };
      const current = await sessions.findOne({
        where: { tokenHash: input.currentTokenHash },
        lock: { mode: 'pessimistic_write' },
      });

      if (!current) return { kind: 'invalid' };
      if (current.revokedAt) {
        if (current.rotatedToId) {
          await sessions.update(
            { familyId: current.familyId, revokedAt: IsNull() },
            { revokedAt: input.now },
          );
          await manager.getRepository(AuditEventOrmEntity).insert({
            id: randomUUID(),
            eventType: 'RefreshTokenReused',
            actorAccountId: current.accountId,
            targetAccountId: current.accountId,
            requestId: input.next.context.requestId ?? null,
            detail: {},
          });
          return { kind: 'reused' };
        }
        return { kind: 'invalid' };
      }

      if (current.expiresAt.getTime() <= input.now.getTime()) {
        await sessions.update(current.id, { revokedAt: input.now });
        return { kind: 'invalid' };
      }

      if (account.authProvider === 'ftisu') return { kind: 'invalid' };
      if (isAccountBanned(account, input.now)) {
        await sessions.update(
          { accountId: account.id, revokedAt: IsNull() },
          { revokedAt: input.now },
        );
        return { kind: 'banned', bannedUntil: account.bannedUntil };
      }

      const next = sessions.create({
        id: input.next.id,
        familyId: current.familyId,
        accountId: current.accountId,
        tokenHash: input.next.tokenHash,
        scope: current.scope ?? 'openid profile email',
        expiresAt: input.next.expiresAt,
        ipAddress: input.next.context.ipAddress?.slice(0, 64) ?? null,
        userAgent: input.next.context.userAgent?.slice(0, 500) ?? null,
      });
      await sessions.save(next);
      await sessions.update(current.id, {
        revokedAt: input.now,
        lastUsedAt: input.now,
        rotatedToId: next.id,
      });
      return { kind: 'rotated', account, sessionId: next.id, scope: next.scope };
    });
  }

  async revokeRefreshSession(tokenHash: string, accountId: string, now: Date): Promise<boolean> {
    const result = await this.dataSource
      .getRepository(RefreshSessionOrmEntity)
      .update({ tokenHash, accountId, revokedAt: IsNull() }, { revokedAt: now });
    return (result.affected ?? 0) > 0;
  }

  /** Tokens are checked against their session family, so logout/reset/reuse is immediate. */
  async isSessionActive(
    sessionId: string,
    accountId: string,
    provider: 'local' | 'ftisu',
  ): Promise<boolean> {
    if (provider === 'ftisu') {
      const rows = await this.dataSource.query<{ id: string }[]>(
        'SELECT 1 FROM ftisu_sessions WHERE id=$1 AND account_id=$2 AND revoked_at IS NULL AND expires_at>now()',
        [sessionId, accountId],
      );
      return rows.length > 0;
    }
    const rows = await this.dataSource.query<{ id: string }[]>(
      `SELECT 1 FROM refresh_sessions original JOIN refresh_sessions active
       ON active.family_id=original.family_id
       WHERE original.id=$1 AND original.account_id=$2
         AND active.revoked_at IS NULL AND active.expires_at>now() LIMIT 1`,
      [sessionId, accountId],
    );
    return rows.length > 0;
  }

  async revokeByRefreshToken(hash: string): Promise<void> {
    await this.dataSource.query(
      `UPDATE refresh_sessions SET revoked_at=now() WHERE family_id IN
       (SELECT family_id FROM refresh_sessions WHERE token_hash=$1) AND revoked_at IS NULL`,
      [hash],
    );
  }

  async revokeBySession(sessionId: string, accountId: string): Promise<void> {
    await this.dataSource.query(
      `UPDATE refresh_sessions SET revoked_at=now() WHERE family_id IN
       (SELECT family_id FROM refresh_sessions WHERE id=$1 AND account_id=$2)
       AND revoked_at IS NULL`,
      [sessionId, accountId],
    );
  }

  async createBrowserSession(input: {
    accountId: string;
    sessionId: string;
    tokenHash: string;
    scope: string;
    expiresAt: Date;
  }): Promise<boolean> {
    const rows = await this.dataSource.query<{ id: string }[]>(
      `INSERT INTO local_browser_sessions(token_hash,account_id,family_id,scope,expires_at)
       SELECT $1,s.account_id,s.family_id,$4,LEAST($5,s.expires_at)
       FROM refresh_sessions s WHERE s.id=$2 AND s.account_id=$3 AND s.revoked_at IS NULL AND s.expires_at>now()
       RETURNING id`,
      [input.tokenHash, input.sessionId, input.accountId, input.scope, input.expiresAt],
    );
    return rows.length > 0;
  }

  async readBrowserSession(
    hash: string,
  ): Promise<{ accountId: string; sessionId: string; scope: string } | null> {
    const [row] = await this.dataSource.query<
      { accountId: string; sessionId: string; scope: string }[]
    >(
      `SELECT b.account_id AS "accountId",s.id AS "sessionId",b.scope FROM local_browser_sessions b
       JOIN LATERAL (SELECT id FROM refresh_sessions WHERE family_id=b.family_id
         AND account_id=b.account_id AND revoked_at IS NULL AND expires_at>now()
         ORDER BY created_at DESC LIMIT 1) s ON true
       WHERE b.token_hash=$1 AND b.revoked_at IS NULL AND b.expires_at>now()`,
      [hash],
    );
    return row ?? null;
  }

  async revokeBrowserSession(hash: string): Promise<void> {
    await this.dataSource.transaction(async (manager) => {
      await manager.query(
        `UPDATE refresh_sessions SET revoked_at=now() WHERE family_id IN
        (SELECT family_id FROM local_browser_sessions WHERE token_hash=$1) AND revoked_at IS NULL`,
        [hash],
      );
      await manager.query(
        'UPDATE local_browser_sessions SET revoked_at=now() WHERE token_hash=$1',
        [hash],
      );
    });
  }

  async changePassword(
    account: AccountOrmEntity,
    sessionId: string,
    hash: string,
  ): Promise<boolean> {
    return this.dataSource.transaction(async (manager) => {
      const accounts = manager.getRepository(AccountOrmEntity);
      const current = await accounts.findOne({
        where: { id: account.id },
        lock: { mode: 'pessimistic_write' },
      });
      if (
        !current ||
        current.authProvider !== 'local' ||
        current.passwordHash !== account.passwordHash ||
        isAccountBanned(current)
      )
        return false;
      const sessions = manager.getRepository(RefreshSessionOrmEntity);
      const session = await sessions.findOneBy({ id: sessionId, accountId: account.id });
      if (!session || !(await this.isSessionActive(sessionId, account.id, 'local'))) return false;
      await accounts.update(account.id, { passwordHash: hash });
      await manager.query(
        'UPDATE refresh_sessions SET revoked_at=now() WHERE account_id=$1 AND family_id<>$2 AND revoked_at IS NULL',
        [account.id, session.familyId],
      );
      await manager.getRepository(AuditEventOrmEntity).insert({
        id: randomUUID(),
        eventType: 'PasswordChanged',
        actorAccountId: account.id,
        targetAccountId: account.id,
        detail: { otherSessionsRevoked: true },
      });
      return true;
    });
  }

  async createPasswordReset(input: {
    accountId: string;
    tokenHash: string;
    expiresAt: Date;
    now: Date;
    context: ClientContext;
  }): Promise<void> {
    await this.dataSource.transaction(async (manager) => {
      const resets = manager.getRepository(PasswordResetTokenOrmEntity);
      await resets.update(
        { accountId: input.accountId, consumedAt: IsNull() },
        { consumedAt: input.now },
      );
      await resets.insert({
        id: randomUUID(),
        accountId: input.accountId,
        tokenHash: input.tokenHash,
        expiresAt: input.expiresAt,
      });
      await manager.getRepository(AuditEventOrmEntity).insert({
        id: randomUUID(),
        eventType: 'PasswordResetRequested',
        actorAccountId: input.accountId,
        targetAccountId: input.accountId,
        requestId: input.context.requestId ?? null,
        detail: {},
      });
    });
  }

  async consumePasswordReset(input: {
    tokenHash: string;
    passwordHash: string;
    now: Date;
    context: ClientContext;
  }): Promise<boolean> {
    return this.dataSource.transaction(async (manager) => {
      const resets = manager.getRepository(PasswordResetTokenOrmEntity);
      const hint = await resets.findOneBy({ tokenHash: input.tokenHash });
      if (!hint) return false;
      const account = await manager.getRepository(AccountOrmEntity).findOne({
        where: { id: hint.accountId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!account || account.authProvider === 'ftisu') return false;
      const reset = await resets.findOne({
        where: { tokenHash: input.tokenHash },
        lock: { mode: 'pessimistic_write' },
      });
      if (!reset || reset.consumedAt || reset.expiresAt.getTime() <= input.now.getTime()) {
        return false;
      }

      if (
        (await manager.getRepository(AccountOrmEntity).findOneBy({ id: reset.accountId }))
          ?.authProvider === 'ftisu'
      )
        return false;

      await manager.getRepository(AccountOrmEntity).update(reset.accountId, {
        passwordHash: input.passwordHash,
      });
      await resets.update(reset.id, { consumedAt: input.now });
      await manager
        .getRepository(RefreshSessionOrmEntity)
        .update({ accountId: reset.accountId, revokedAt: IsNull() }, { revokedAt: input.now });
      await manager.getRepository(AuditEventOrmEntity).insert({
        id: randomUUID(),
        eventType: 'PasswordResetCompleted',
        actorAccountId: reset.accountId,
        targetAccountId: reset.accountId,
        requestId: input.context.requestId ?? null,
        detail: { sessionsRevoked: true },
      });
      return true;
    });
  }
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'driverError' in error &&
    typeof error.driverError === 'object' &&
    error.driverError !== null &&
    'code' in error.driverError &&
    error.driverError.code === '23505'
  );
}
