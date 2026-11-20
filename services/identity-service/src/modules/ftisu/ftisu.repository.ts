import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { DataSource, type EntityManager } from 'typeorm';
import { AccountOrmEntity, isAccountBanned } from '../../database/entities/account.orm-entity';
import { ApiException } from '../../shared/http/api-exception';
import type { FtisuUser } from './ftisu.provider';

export interface FtisuSessionRow {
  id: string;
  token_hash: string;
  account_id: string;
  encrypted_tokens: string;
  expires_at: Date;
  revoked_at: Date | null;
}

@Injectable()
export class FtisuRepository {
  constructor(private readonly dataSource: DataSource) {}

  async createSession(input: {
    hash: string;
    encryptedTokens: string;
    user: FtisuUser;
    issuer: string;
    link?: { accountId: string; sessionId: string };
  }): Promise<void> {
    try {
      await this.dataSource.transaction(async (manager) => {
        if (input.link) await this.linkLocalAccount(manager, input.issuer, input.user, input.link);
        const account = await this.syncAccount(manager, input.issuer, input.user);
        await manager.query(
          `INSERT INTO ftisu_sessions(id, token_hash, account_id, encrypted_tokens, expires_at)
          VALUES($1,$2,$3,$4,now() + interval '7 days')`,
          [randomUUID(), input.hash, account.id, input.encryptedTokens],
        );
        await manager
          .getRepository(AccountOrmEntity)
          .update(account.id, { lastLoginAt: new Date() });
      });
    } catch (error) {
      if ((error as { code?: string }).code === '23505') throw identityConflict();
      throw error;
    }
  }

  /** Explicit proof of both identities; never infer a merge from email alone. */
  private async linkLocalAccount(
    manager: EntityManager,
    issuer: string,
    user: FtisuUser,
    link: { accountId: string; sessionId: string },
  ): Promise<void> {
    await lockIdentity(manager, issuer, user.sub);
    const accounts = manager.getRepository(AccountOrmEntity);
    const account = await accounts.findOne({
      where: { id: link.accountId },
      lock: { mode: 'pessimistic_write' },
    });
    if (!account || account.authProvider !== 'local' || isAccountBanned(account))
      throw sessionInvalid();
    if (
      user.email_verified !== true ||
      typeof user.email !== 'string' ||
      account.email.toLowerCase() !== user.email.toLowerCase().trim()
    ) {
      throw new ApiException(
        'FTISU_LINK_EMAIL_MISMATCH',
        'Both accounts need the same email, verified by FTISU.',
        409,
      );
    }
    const existing = await accounts.findOneBy({ ftisuIssuer: issuer, ftisuSubject: user.sub });
    if (existing && existing.id !== account.id) throw identityConflict();
    const active = await manager.query<{ id: string }[]>(
      `SELECT current.id FROM refresh_sessions original JOIN refresh_sessions current ON current.family_id=original.family_id
       WHERE original.id=$1 AND original.account_id=$2 AND current.revoked_at IS NULL AND current.expires_at>now()
       FOR UPDATE OF current`,
      [link.sessionId, account.id],
    );
    if (!active.length) throw sessionInvalid();
    await accounts.update(account.id, {
      authProvider: 'ftisu',
      ftisuIssuer: issuer,
      ftisuSubject: user.sub,
    });
    await manager.query(
      'UPDATE refresh_sessions SET revoked_at=now() WHERE account_id=$1 AND revoked_at IS NULL',
      [account.id],
    );
    await manager.query(
      'UPDATE local_browser_sessions SET revoked_at=now() WHERE account_id=$1 AND revoked_at IS NULL',
      [account.id],
    );
    await manager.query(
      'UPDATE password_reset_tokens SET consumed_at=now() WHERE account_id=$1 AND consumed_at IS NULL',
      [account.id],
    );
  }

  /** Ordinary token reads do not serialize requests behind provider calls. */
  async readSession(hash: string): Promise<FtisuSessionRow> {
    const [row] = await this.dataSource.query<FtisuSessionRow[]>(
      'SELECT * FROM ftisu_sessions WHERE token_hash=$1',
      [hash],
    );
    if (!row || row.revoked_at || new Date(row.expires_at).getTime() <= Date.now())
      throw sessionInvalid();
    return row;
  }

  /** A response for an old access token must not revoke a newer token generation. */
  async revokeIfCurrent(hash: string, encryptedTokens: string): Promise<boolean> {
    const rows = await this.dataSource.query<{ id: string }[]>(
      `WITH revoked AS (
         UPDATE ftisu_sessions SET revoked_at=now()
         WHERE token_hash=$1 AND encrypted_tokens=$2 AND revoked_at IS NULL RETURNING id
       ) SELECT id FROM revoked`,
      [hash, encryptedTokens],
    );
    return rows.length > 0;
  }

  /**
   * Short local checks and writes only, never a provider call. Takes its locks in
   * the order every writer uses: FTISU identity, then account, then session rows.
   * An admin ban locks the account before revoking its sessions, so locking the
   * session first here would let the two deadlock.
   */
  async withSession<T>(
    hash: string,
    operation: (row: FtisuSessionRow, manager: EntityManager) => Promise<T>,
  ): Promise<T> {
    const result = await this.dataSource.transaction(
      async (manager): Promise<{ value: T } | { error: ApiException }> => {
        const [owner] = await manager.query<
          { account_id: string; ftisu_issuer: string; ftisu_subject: string }[]
        >(
          `SELECT s.account_id, a.ftisu_issuer, a.ftisu_subject FROM ftisu_sessions s
         JOIN accounts a ON a.id = s.account_id WHERE s.token_hash=$1`,
          [hash],
        );
        if (!owner) return { error: sessionInvalid() };
        await lockIdentity(manager, owner.ftisu_issuer, owner.ftisu_subject);
        await manager.query('SELECT id FROM accounts WHERE id=$1 FOR UPDATE', [owner.account_id]);
        const [row] = await manager.query<FtisuSessionRow[]>(
          'SELECT * FROM ftisu_sessions WHERE token_hash=$1 FOR UPDATE',
          [hash],
        );
        if (!row || row.revoked_at || new Date(row.expires_at).getTime() <= Date.now()) {
          return { error: sessionInvalid() };
        }
        try {
          return { value: await operation(row, manager) };
        } catch (error) {
          if (invalidatesSession(error)) {
            await manager.query('UPDATE ftisu_sessions SET revoked_at=now() WHERE id=$1', [row.id]);
            return { error };
          }
          throw error;
        }
      },
    );
    if ('error' in result) throw result.error;
    return result.value;
  }

  /**
   * Serializes token refresh for one session, so only one process spends its
   * single-use refresh token. Holds an advisory lock but no row lock: other
   * requests, logout and admin bans proceed while the provider call is in flight.
   */
  async withRefreshLock<T>(
    hash: string,
    operation: (row: FtisuSessionRow, manager: EntityManager) => Promise<T>,
  ): Promise<T> {
    return this.dataSource.transaction(async (manager) => {
      await manager.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [
        `ftisu-refresh|${hash}`,
      ]);
      const [row] = await manager.query<FtisuSessionRow[]>(
        'SELECT * FROM ftisu_sessions WHERE token_hash=$1',
        [hash],
      );
      if (!row || row.revoked_at || new Date(row.expires_at).getTime() <= Date.now())
        throw sessionInvalid();
      return operation(row, manager);
    });
  }

  /** Stores refreshed tokens unless the session was revoked or expired meanwhile. */
  async replaceTokens(
    manager: EntityManager,
    row: FtisuSessionRow,
    encryptedTokens: string,
  ): Promise<boolean> {
    const rows = await manager.query<{ id: string }[]>(
      `WITH replaced AS (
         UPDATE ftisu_sessions SET encrypted_tokens=$1
         WHERE id=$2 AND encrypted_tokens=$3 AND revoked_at IS NULL AND expires_at > now() RETURNING id
       ) SELECT id FROM replaced`,
      [encryptedTokens, row.id, row.encrypted_tokens],
    );
    return rows.length > 0;
  }

  /** The session's account when the stored FTISU identity must not be rewritten. */
  async activeAccount(manager: EntityManager, accountId: string): Promise<AccountOrmEntity> {
    const account = await manager.getRepository(AccountOrmEntity).findOneBy({ id: accountId });
    if (!account) throw sessionInvalid();
    if (isAccountBanned(account))
      throw new ApiException('ACCOUNT_BANNED', 'This account is banned', 423);
    return account;
  }

  async syncAccount(
    manager: EntityManager,
    issuer: string,
    user: FtisuUser,
  ): Promise<AccountOrmEntity> {
    if (
      user.email_verified !== true ||
      typeof user.email !== 'string' ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(user.email) ||
      user.email.length > 254
    ) {
      throw new ApiException('FTISU_EMAIL_REQUIRED', 'The FTISU account needs a verified email.', 403);
    }
    await lockIdentity(manager, issuer, user.sub);
    const accounts = manager.getRepository(AccountOrmEntity);
    let account = await accounts.findOneBy({ ftisuIssuer: issuer, ftisuSubject: user.sub });
    const email = user.email.toLowerCase().trim();
    const sameEmail = await accounts.findOneBy({ email });
    if (sameEmail && sameEmail.id !== account?.id) throw identityConflict();
    const roles = [
      ...new Set(
        (user.roles ?? []).filter((role) =>
          ['Admin', 'Staff', 'Lecturer', 'Student'].includes(role),
        ),
      ),
    ];
    const [first = 'FTISU', ...rest] = (user.name?.trim() || 'FTISU User').split(/\s+/);
    if (!account) {
      account = accounts.create({
        email,
        passwordHash: '!FTISU_EXTERNAL_ACCOUNT',
        authProvider: 'ftisu',
        ftisuIssuer: issuer,
        ftisuSubject: user.sub,
      });
    }
    if (isAccountBanned(account))
      throw new ApiException('ACCOUNT_BANNED', 'This account is banned', 423);
    Object.assign(account, {
      email,
      firstName: first.slice(0, 60),
      lastName: rest.join(' ').slice(0, 60),
      ftisuRoles: roles,
      identityRoles: roles,
      identityFullName: user.name ?? null,
      role: roles.includes('Admin') ? 'admin' : 'user',
    });
    return accounts.save(account);
  }

  async revoke(hash: string): Promise<string | null> {
    return this.dataSource.transaction(async (manager) => {
      const [row] = await manager.query<FtisuSessionRow[]>(
        'SELECT * FROM ftisu_sessions WHERE token_hash=$1 FOR UPDATE',
        [hash],
      );
      if (!row) return null;
      await manager.query('UPDATE ftisu_sessions SET revoked_at=now() WHERE id=$1', [row.id]);
      return row.encrypted_tokens;
    });
  }
}

/** Serializes work on one FTISU identity; re-entrant within a transaction. */
async function lockIdentity(
  manager: EntityManager,
  issuer: string,
  subject: string,
): Promise<void> {
  await manager.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [
    `${issuer}|${subject}`,
  ]);
}

export function sessionInvalid(): ApiException {
  return new ApiException(
    'FTISU_SESSION_INVALID',
    'The FTISU session expired. Please sign in again.',
    401,
  );
}
export function invalidatesSession(error: unknown): error is ApiException {
  return (
    error instanceof ApiException &&
    [
      'FTISU_INVALID_TOKEN',
      'FTISU_INVALID_GRANT',
      'FTISU_INVALID_IDENTITY',
      'FTISU_SESSION_INVALID',
      'ACCOUNT_BANNED',
      'FTISU_EMAIL_REQUIRED',
      'FTISU_ACCOUNT_INACTIVE',
      'FTISU_PASSWORD_CHANGE_REQUIRED',
    ].includes(error.code)
  );
}
function identityConflict(): ApiException {
  return new ApiException(
    'FTISU_ACCOUNT_LINK_REQUIRED',
    'This email belongs to another LaTeX Studio account. An administrator needs to verify the account link.',
    409,
  );
}
