import { HttpStatus, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  isAccountBanned,
  type AccountOrmEntity,
  type AccountRole,
  type AccountStatus,
} from '../../database/entities/account.orm-entity';
import { ApiException } from '../../shared/http/api-exception';
import type { ClientContext } from '../../shared/http/client-context';
import { isUuid } from '../../shared/validation';
import { TokenService } from '../auth/token.service';
import {
  AdminRepository,
  type AccountStatistics,
  type AdminAuditAction,
  type AuditEntry,
} from './admin.repository';
import { decodeAuditCursor, encodeAuditCursor } from './audit-cursor';
import { BanList } from './ban-list';

/**
 * `GET /admin/users` is unpaginated in the contract. The cap keeps a growing
 * account table from turning one request into an unbounded response.
 */
const MAX_LISTED_ACCOUNTS = 200;

const UNKNOWN_NAME = 'Deleted account';
const UNKNOWN_EMAIL = 'unknown@invalid';

interface AdminUserView {
  id: string;
  firstName: string;
  lastName: string;
  email: string;
  role: AccountRole;
  status: AccountStatus;
  createdAt: string;
  lastLoginAt?: string;
  bannedAt?: string;
  bannedUntil?: string;
  banReason?: string;
}

interface AdminAuditLogView {
  id: string;
  action: AdminAuditAction;
  actorName: string;
  actorEmail: string;
  targetUserId: string;
  targetName: string;
  targetEmail: string;
  detail?: string;
  createdAt: string;
}

export interface SetAccountStatusInput {
  status: AccountStatus;
  reason?: string;
  bannedUntil?: string;
}

@Injectable()
export class AdminService {
  constructor(
    private readonly repository: AdminRepository,
    private readonly tokens: TokenService,
    private readonly config: ConfigService,
    private readonly banList: BanList,
  ) {}

  async statistics(): Promise<AccountStatistics> {
    return this.repository.statistics(new Date());
  }

  async listUsers(filter: {
    search?: string;
    status?: AccountStatus;
    role?: AccountRole;
  }): Promise<{ users: AdminUserView[] }> {
    const now = new Date();
    const accounts = await this.repository.listAccounts(
      { ...filter, limit: MAX_LISTED_ACCOUNTS },
      now,
    );
    return { users: accounts.map((account) => toAdminUser(account, now)) };
  }

  async setUserStatus(
    actor: AccountOrmEntity,
    userId: string,
    input: SetAccountStatusInput,
    context: ClientContext,
  ): Promise<Record<string, never>> {
    const now = new Date();
    const banning = input.status === 'banned';
    const bannedUntil = parseBannedUntil(input.bannedUntil, banning, now);
    const targetId = this.assertKnownId(userId);

    if (banning && actor.id === targetId) {
      throw new ApiException(
        'ACCOUNT_STATE_CONFLICT',
        'An administrator cannot ban their own account',
        HttpStatus.CONFLICT,
      );
    }

    const result = await this.repository.changeAccountStatus({
      targetId,
      status: input.status,
      reason: input.reason?.trim() || null,
      bannedUntil,
      actor,
      now,
      context,
    });
    if (result.kind === 'unknownAccount') throw userNotFound();

    // Access tokens issued before the ban stay valid until they expire, so tell
    // the gateway to reject them until then. A timed ban may lapse sooner, and
    // the key must not block tokens issued after the account is active again.
    if (banning) {
      const tokenTtlSeconds = this.config.getOrThrow<number>('jwt.accessTtlSeconds');
      const untilLapse = bannedUntil
        ? Math.ceil((bannedUntil.getTime() - now.getTime()) / 1000)
        : tokenTtlSeconds;
      await this.banList.add(targetId, Math.min(tokenTtlSeconds, untilLapse));
    } else {
      await this.banList.remove(targetId);
    }

    return {};
  }

  async requestPasswordReset(
    actor: AccountOrmEntity,
    userId: string,
    context: ClientContext,
  ): Promise<{ sentTo: string; expiresAt: string; resetUrl?: string }> {
    const now = new Date();
    const token = this.tokens.generateOpaqueToken(32);
    const expiresAt = this.tokens.passwordResetExpiresAt(now);

    const result = await this.repository.createPasswordReset({
      targetId: this.assertKnownId(userId),
      tokenHash: this.tokens.hashOpaqueToken(token),
      expiresAt,
      actor,
      now,
      context,
    });
    if (result.kind === 'unknownAccount') throw userNotFound();

    const showResetUrl = this.config.get<boolean>('returnPasswordResetUrl') === true;
    return {
      sentTo: result.account.email,
      expiresAt: expiresAt.toISOString(),
      ...(showResetUrl
        ? {
            resetUrl: `${this.config.getOrThrow<string>('frontendUrl')}/reset-password?token=${token}`,
          }
        : {}),
    };
  }

  async revokeSessions(
    actor: AccountOrmEntity,
    userId: string,
    context: ClientContext,
  ): Promise<Record<string, never>> {
    const result = await this.repository.revokeAllSessions({
      targetId: this.assertKnownId(userId),
      actor,
      now: new Date(),
      context,
    });
    if (result.kind === 'unknownAccount') throw userNotFound();

    return {};
  }

  async listAuditLogs(input: {
    limit: number;
    cursor?: string;
  }): Promise<{ logs: AdminAuditLogView[]; nextCursor?: string }> {
    const cursor = input.cursor === undefined ? null : decodeAuditCursor(input.cursor);
    if (input.cursor !== undefined && cursor === null) {
      throw new ApiException(
        'VALIDATION_FAILED',
        'Audit log cursor is malformed',
        HttpStatus.BAD_REQUEST,
      );
    }

    const page = await this.repository.listAuditEvents({ limit: input.limit, cursor });
    return {
      logs: page.entries.map((entry) => toAuditLog(entry)),
      ...(page.nextCursor ? { nextCursor: encodeAuditCursor(page.nextCursor) } : {}),
    };
  }

  /**
   * Unknown and malformed ids answer alike so an administrator cannot probe the
   * id space through response-code differences.
   *
   * Postgres matches `uuid` values case-insensitively and stores them lowercase,
   * so the id is lowercased here. Comparing the raw path segment against an
   * account id would let `/users/<OWN-ID-UPPERCASED>` slip past identity checks.
   */
  private assertKnownId(userId: string): string {
    if (!isUuid(userId)) throw userNotFound();
    return userId.toLowerCase();
  }
}

function parseBannedUntil(value: string | undefined, banning: boolean, now: Date): Date | null {
  if (value === undefined) return null;
  if (!banning) {
    throw new ApiException(
      'VALIDATION_FAILED',
      'bannedUntil is only valid when status is banned',
      HttpStatus.BAD_REQUEST,
    );
  }

  const bannedUntil = new Date(value);
  if (bannedUntil.getTime() <= now.getTime()) {
    throw new ApiException(
      'VALIDATION_FAILED',
      'bannedUntil must be in the future',
      HttpStatus.BAD_REQUEST,
    );
  }
  return bannedUntil;
}

function userNotFound(): ApiException {
  return new ApiException('USER_NOT_FOUND', 'Account does not exist', HttpStatus.NOT_FOUND);
}

function toAdminUser(account: AccountOrmEntity, now: Date): AdminUserView {
  const banned = isAccountBanned(account, now);
  return {
    id: account.id,
    firstName: account.firstName,
    lastName: account.lastName,
    email: account.email,
    role: account.role,
    status: banned ? 'banned' : 'active',
    createdAt: account.createdAt.toISOString(),
    ...(account.lastLoginAt ? { lastLoginAt: account.lastLoginAt.toISOString() } : {}),
    ...(banned && account.bannedAt ? { bannedAt: account.bannedAt.toISOString() } : {}),
    ...(banned && account.bannedUntil ? { bannedUntil: account.bannedUntil.toISOString() } : {}),
    ...(banned && account.banReason ? { banReason: account.banReason } : {}),
  };
}

function toAuditLog(entry: AuditEntry): AdminAuditLogView {
  const detail = formatDetail(entry.detail);
  return {
    id: entry.id,
    action: entry.action,
    actorName: entry.actorName ?? UNKNOWN_NAME,
    actorEmail: entry.actorEmail ?? UNKNOWN_EMAIL,
    targetUserId: entry.targetUserId ?? '',
    targetName: entry.targetName ?? UNKNOWN_NAME,
    targetEmail: entry.targetEmail ?? UNKNOWN_EMAIL,
    ...(detail === undefined ? {} : { detail }),
    createdAt: entry.createdAt.toISOString(),
  };
}

function formatDetail(detail: Record<string, unknown>): string | undefined {
  const parts: string[] = [];
  if (typeof detail.reason === 'string' && detail.reason !== '') parts.push(detail.reason);
  if (typeof detail.bannedUntil === 'string') parts.push(`Banned until ${detail.bannedUntil}`);
  if (detail.initiatedBy === 'administrator') parts.push('Requested by an administrator');
  if (typeof detail.sessionsRevoked === 'number') {
    parts.push(`${detail.sessionsRevoked} session(s) revoked`);
  }
  return parts.length === 0 ? undefined : parts.join('; ');
}
