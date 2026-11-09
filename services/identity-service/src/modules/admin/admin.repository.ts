import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { Brackets, DataSource, IsNull, type EntityManager } from 'typeorm';
import {
  AccountOrmEntity,
  isAccountBanned,
  type AccountRole,
  type AccountStatus,
} from '../../database/entities/account.orm-entity';
import { AuditEventOrmEntity } from '../../database/entities/audit-event.orm-entity';
import { PasswordResetTokenOrmEntity } from '../../database/entities/password-reset-token.orm-entity';
import { RefreshSessionOrmEntity } from '../../database/entities/refresh-session.orm-entity';
import type { ClientContext } from '../../shared/http/client-context';
import { ApiException } from '../../shared/http/api-exception';

/**
 * Audit actions exposed by `GET /admin/audit-logs`. The persisted `event_type`
 * column keeps the past-tense domain naming; this is the stable wire contract.
 */
export type AdminAuditAction =
  | 'account.banned'
  | 'account.unbanned'
  | 'password_reset.requested'
  | 'sessions.revoked';

const AUDIT_ACTION_BY_EVENT_TYPE: Record<string, AdminAuditAction> = {
  AccountBanned: 'account.banned',
  AccountUnbanned: 'account.unbanned',
  PasswordResetRequested: 'password_reset.requested',
  SessionsRevoked: 'sessions.revoked',
};

/**
 * A timed ban expires without a write, so "banned" always means the stored
 * status plus a still-running deadline. Mirrors `isAccountBanned`.
 */
const EFFECTIVELY_BANNED =
  "account.status = 'banned' AND (account.bannedUntil IS NULL OR account.bannedUntil > :now)";

export interface AccountStatistics {
  totalUsers: number;
  activeUsers: number;
  bannedUsers: number;
  administrators: number;
}

export interface AccountFilter {
  search?: string;
  status?: AccountStatus;
  role?: AccountRole;
  limit: number;
}

/**
 * Keyset position in the audit log. `createdAt` is the exact Postgres value as a
 * UTC string with six fractional digits. It must not pass through a JS `Date`:
 * that truncates to milliseconds, and the `<` comparison would then skip every
 * row sharing the boundary row's millisecond.
 */
export interface AuditCursor {
  createdAt: string;
  id: string;
}

export interface AuditEntry {
  id: string;
  action: AdminAuditAction;
  actorName: string | null;
  actorEmail: string | null;
  targetUserId: string | null;
  targetName: string | null;
  targetEmail: string | null;
  detail: Record<string, unknown>;
  createdAt: Date;
}

export interface AuditPage {
  entries: AuditEntry[];
  nextCursor: AuditCursor | null;
}

export interface StatusChangeCommand {
  targetId: string;
  status: AccountStatus;
  reason: string | null;
  bannedUntil: Date | null;
  actor: AccountOrmEntity;
  now: Date;
  context: ClientContext;
}

export interface AdminActionCommand {
  targetId: string;
  actor: AccountOrmEntity;
  now: Date;
  context: ClientContext;
}

export interface PasswordResetCommand extends AdminActionCommand {
  tokenHash: string;
  expiresAt: Date;
}

export type AccountNotFound = { kind: 'unknownAccount' };

export type StatusChangeResult =
  | { kind: 'changed'; account: AccountOrmEntity; sessionsRevoked: number }
  | AccountNotFound;

export type SessionRevocationResult =
  | { kind: 'revoked'; account: AccountOrmEntity; sessionsRevoked: number }
  | AccountNotFound;

export type PasswordResetResult = { kind: 'created'; account: AccountOrmEntity } | AccountNotFound;

interface StatisticsRow {
  total: string;
  banned: string;
  administrators: string;
}

interface AuditRow {
  id: string;
  event_type: string;
  detail: Record<string, unknown> | null;
  created_at: Date;
  cursor_created_at: string;
  target_account_id: string | null;
  actor_first_name: string | null;
  actor_last_name: string | null;
  actor_email: string | null;
  target_first_name: string | null;
  target_last_name: string | null;
  target_email: string | null;
}

@Injectable()
export class AdminRepository {
  constructor(private readonly dataSource: DataSource) {}

  async statistics(now: Date): Promise<AccountStatistics> {
    const [row] = await this.dataSource.query<StatisticsRow[]>(
      `SELECT count(*) AS total,
              count(*) FILTER (
                WHERE status = 'banned' AND (banned_until IS NULL OR banned_until > $1)
              ) AS banned,
              count(*) FILTER (WHERE role = 'admin') AS administrators
       FROM accounts`,
      [now],
    );

    const totalUsers = Number(row.total);
    const bannedUsers = Number(row.banned);
    return {
      totalUsers,
      activeUsers: totalUsers - bannedUsers,
      bannedUsers,
      administrators: Number(row.administrators),
    };
  }

  async listAccounts(filter: AccountFilter, now: Date): Promise<AccountOrmEntity[]> {
    const query = this.dataSource
      .getRepository(AccountOrmEntity)
      .createQueryBuilder('account')
      .orderBy('account.createdAt', 'DESC')
      .addOrderBy('account.id', 'DESC')
      .limit(filter.limit);

    if (filter.role) {
      query.andWhere('account.role = :role', { role: filter.role });
    }
    if (filter.status === 'banned') {
      query.andWhere(`(${EFFECTIVELY_BANNED})`, { now });
    } else if (filter.status === 'active') {
      query.andWhere(`NOT (${EFFECTIVELY_BANNED})`, { now });
    }
    if (filter.search) {
      const pattern = `%${escapeLikePattern(filter.search)}%`;
      query.andWhere(
        new Brackets((where) =>
          where
            .where("account.email ILIKE :pattern ESCAPE '\\'", { pattern })
            .orWhere("account.firstName ILIKE :pattern ESCAPE '\\'", { pattern })
            .orWhere("account.lastName ILIKE :pattern ESCAPE '\\'", { pattern }),
        ),
      );
    }

    return query.getMany();
  }

  async changeAccountStatus(command: StatusChangeCommand): Promise<StatusChangeResult> {
    return this.dataSource.transaction(async (manager) => {
      const accounts = manager.getRepository(AccountOrmEntity);
      const account = await accounts.findOne({
        where: { id: command.targetId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!account) return { kind: 'unknownAccount' };

      const banning = command.status === 'banned';
      await accounts.update(account.id, {
        status: command.status,
        bannedAt: resolveBannedAt(account, command.status, command.now),
        bannedUntil: banning ? command.bannedUntil : null,
        banReason: banning ? command.reason : null,
      });

      const sessionsRevoked = banning
        ? await this.revokeSessions(manager, account.id, command.now)
        : 0;

      await this.insertAudit(manager, {
        eventType: banning ? 'AccountBanned' : 'AccountUnbanned',
        command,
        target: account,
        detail: {
          ...(command.reason === null ? {} : { reason: command.reason }),
          ...(banning && command.bannedUntil
            ? { bannedUntil: command.bannedUntil.toISOString() }
            : {}),
          ...(banning ? { sessionsRevoked } : {}),
        },
      });

      return {
        kind: 'changed',
        account: await accounts.findOneByOrFail({ id: account.id }),
        sessionsRevoked,
      };
    });
  }

  async revokeAllSessions(command: AdminActionCommand): Promise<SessionRevocationResult> {
    return this.dataSource.transaction(async (manager) => {
      // Account before sessions, the order FTISU session checks also lock in.
      const account = await manager.getRepository(AccountOrmEntity).findOne({
        where: { id: command.targetId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!account) return { kind: 'unknownAccount' };

      const sessionsRevoked = await this.revokeSessions(manager, account.id, command.now);
      await this.insertAudit(manager, {
        eventType: 'SessionsRevoked',
        command,
        target: account,
        detail: { sessionsRevoked },
      });

      return { kind: 'revoked', account, sessionsRevoked };
    });
  }

  async createPasswordReset(command: PasswordResetCommand): Promise<PasswordResetResult> {
    return this.dataSource.transaction(async (manager) => {
      const account = await manager
        .getRepository(AccountOrmEntity)
        .findOneBy({ id: command.targetId });
      if (!account) return { kind: 'unknownAccount' };

      const resets = manager.getRepository(PasswordResetTokenOrmEntity);
      if (account.authProvider === 'ftisu') {
        throw new ApiException(
          'FTISU_PASSWORD_MANAGED', 'Mật khẩu tài khoản này được quản lý tại FTISU LMS.', 409);
      }
      await resets.update(
        { accountId: account.id, consumedAt: IsNull() },
        { consumedAt: command.now },
      );
      await resets.insert({
        id: randomUUID(),
        accountId: account.id,
        tokenHash: command.tokenHash,
        expiresAt: command.expiresAt,
      });
      await this.insertAudit(manager, {
        eventType: 'PasswordResetRequested',
        command,
        target: account,
        detail: { initiatedBy: 'administrator' },
      });

      return { kind: 'created', account };
    });
  }

  async listAuditEvents(input: { limit: number; cursor: AuditCursor | null }): Promise<AuditPage> {
    const rows = await this.dataSource.query<AuditRow[]>(
      `SELECT event.id,
              event.event_type,
              event.detail,
              event.created_at,
              to_char(event.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
                AS cursor_created_at,
              event.target_account_id,
              actor.first_name AS actor_first_name,
              actor.last_name AS actor_last_name,
              actor.email AS actor_email,
              target.first_name AS target_first_name,
              target.last_name AS target_last_name,
              target.email AS target_email
       FROM audit_events event
       LEFT JOIN accounts actor ON actor.id = event.actor_account_id
       LEFT JOIN accounts target ON target.id = event.target_account_id
       WHERE event.event_type = ANY($1)
         AND ($2::timestamptz IS NULL
              OR (event.created_at, event.id) < ($2::timestamptz, $3::uuid))
       ORDER BY event.created_at DESC, event.id DESC
       LIMIT $4`,
      [
        Object.keys(AUDIT_ACTION_BY_EVENT_TYPE),
        input.cursor?.createdAt ?? null,
        input.cursor?.id ?? null,
        input.limit + 1,
      ],
    );

    const page = rows.slice(0, input.limit);
    const last = page.at(-1);
    return {
      entries: page.map((row) => toAuditEntry(row)),
      nextCursor:
        rows.length > input.limit && last
          ? { createdAt: last.cursor_created_at, id: last.id }
          : null,
    };
  }

  private async revokeSessions(
    manager: EntityManager,
    accountId: string,
    now: Date,
  ): Promise<number> {
    const result = await manager
      .getRepository(RefreshSessionOrmEntity)
      .update({ accountId, revokedAt: IsNull() }, { revokedAt: now });
    // Local accounts have no FTISU sessions, so this is a no-op for them.
    const ftisu = await manager.query<{ id: string }[]>(
      `WITH revoked AS (
         UPDATE ftisu_sessions SET revoked_at = $1
         WHERE account_id = $2 AND revoked_at IS NULL RETURNING id
       ) SELECT id FROM revoked`,
      [now, accountId],
    );
    return (result.affected ?? 0) + ftisu.length;
  }

  /**
   * Audit rows keep an actor/target snapshot so the trail stays readable after
   * an account row is removed. It must never contain secrets or tokens.
   */
  private async insertAudit(
    manager: EntityManager,
    input: {
      eventType: string;
      command: AdminActionCommand;
      target: AccountOrmEntity;
      detail: Record<string, unknown>;
    },
  ): Promise<void> {
    const { actor, context } = input.command;
    await manager.getRepository(AuditEventOrmEntity).insert({
      id: randomUUID(),
      eventType: input.eventType,
      actorAccountId: actor.id,
      targetAccountId: input.target.id,
      requestId: context.requestId ?? null,
      detail: {
        ...input.detail,
        actorName: joinName(actor.firstName, actor.lastName) ?? '',
        actorEmail: actor.email,
        targetUserId: input.target.id,
        targetName: joinName(input.target.firstName, input.target.lastName) ?? '',
        targetEmail: input.target.email,
      },
    });
  }
}

function toAuditEntry(row: AuditRow): AuditEntry {
  const detail = row.detail ?? {};
  return {
    id: row.id,
    action: AUDIT_ACTION_BY_EVENT_TYPE[row.event_type],
    actorName: joinName(row.actor_first_name, row.actor_last_name) ?? snapshot(detail, 'actorName'),
    actorEmail: row.actor_email ?? snapshot(detail, 'actorEmail'),
    targetUserId: row.target_account_id ?? snapshot(detail, 'targetUserId'),
    targetName:
      joinName(row.target_first_name, row.target_last_name) ?? snapshot(detail, 'targetName'),
    targetEmail: row.target_email ?? snapshot(detail, 'targetEmail'),
    detail,
    createdAt: row.created_at,
  };
}

/**
 * Start time to store for a status change. Re-banning an account that is still
 * banned keeps the original start, but a lapsed timed ban leaves a stale
 * `banned_at` behind (lapsing performs no write), so it must not carry over.
 */
export function resolveBannedAt(
  account: AccountOrmEntity,
  status: AccountStatus,
  now: Date,
): Date | null {
  if (status !== 'banned') return null;
  return isAccountBanned(account, now) ? (account.bannedAt ?? now) : now;
}

function joinName(firstName: string | null, lastName: string | null): string | null {
  const name = [firstName, lastName].filter(Boolean).join(' ').trim();
  return name === '' ? null : name;
}

function snapshot(detail: Record<string, unknown>, key: string): string | null {
  const value = detail[key];
  return typeof value === 'string' && value !== '' ? value : null;
}

function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, (character) => `\\${character}`);
}
