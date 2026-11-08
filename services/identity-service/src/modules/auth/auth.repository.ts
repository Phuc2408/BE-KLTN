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
}

export type RotatedRefreshSession = Omit<NewRefreshSession, 'familyId' | 'accountId'>;

export type RefreshRotationResult =
  | { kind: 'rotated'; account: AccountOrmEntity; sessionId: string }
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
  }): Promise<AccountOrmEntity | null> {
    const repository = this.dataSource.getRepository(AccountOrmEntity);
    try {
      return await repository.save(repository.create({ ...input, role: 'user' }));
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

      const accounts = manager.getRepository(AccountOrmEntity);
      const account = await accounts.findOneBy({ id: current.accountId });
      if (!account) return { kind: 'invalid' };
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
      return { kind: 'rotated', account, sessionId: next.id };
    });
  }

  async revokeRefreshSession(tokenHash: string, accountId: string, now: Date): Promise<boolean> {
    const result = await this.dataSource
      .getRepository(RefreshSessionOrmEntity)
      .update({ tokenHash, accountId, revokedAt: IsNull() }, { revokedAt: now });
    return (result.affected ?? 0) > 0;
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
      const reset = await resets.findOne({
        where: { tokenHash: input.tokenHash },
        lock: { mode: 'pessimistic_write' },
      });
      if (!reset || reset.consumedAt || reset.expiresAt.getTime() <= input.now.getTime()) {
        return false;
      }

      if ((await manager.getRepository(AccountOrmEntity).findOneBy({ id: reset.accountId }))?.authProvider === 'ftisu') return false;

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
