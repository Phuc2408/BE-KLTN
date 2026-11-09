import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiException } from '../../shared/http/api-exception';
import { TokenService } from '../auth/token.service';
import type { UserDto } from '../users/dto/user.dto';
import { toUserDto } from '../users/users.service';
import { FtisuProvider, type FtisuUser, type ProviderTokens } from './ftisu.provider';
import {
  FtisuRepository,
  invalidatesSession,
  sessionInvalid,
  type FtisuSessionRow,
} from './ftisu.repository';
import {
  challenge,
  equalSecret,
  opaqueToken,
  safeNext,
  seal,
  tokenHash,
  unseal,
} from './ftisu.crypto';

interface LoginTransaction {
  state: string;
  nonce: string;
  verifier: string;
  next: string;
  created: number;
}
interface StoredTokens {
  access: string;
  refresh: string;
  expires: number;
  refreshed: number;
  sub: string;
}
export interface FtisuSession {
  user: UserDto;
  accessToken?: string;
  result?: Record<string, unknown>;
}
export interface FtisuStatus {
  enabled: boolean;
  directAuthEnabled: boolean;
  issuer: string;
  redirectUri: string;
  accountUrl: string;
}

@Injectable()
export class FtisuService {
  constructor(
    readonly provider: FtisuProvider,
    private readonly repository: FtisuRepository,
    private readonly localTokens: TokenService,
    private readonly config: ConfigService,
  ) {}

  status(): FtisuStatus {
    return {
      enabled: this.provider.options.enabled,
      directAuthEnabled: this.provider.options.enabled && this.provider.options.directAuth,
      issuer: this.provider.options.issuer,
      redirectUri: this.provider.options.redirectUri,
      accountUrl: `${this.provider.options.issuer}/dashboard`,
    };
  }

  async start(next: unknown): Promise<{ url: string; transaction: string }> {
    this.provider.assertEnabled();
    const transaction: LoginTransaction = {
      state: opaqueToken(),
      nonce: opaqueToken(),
      verifier: opaqueToken(),
      next: safeNext(next, this.provider.options.frontendUrl),
      created: Date.now(),
    };
    const url = await this.provider.authorizationUrl(
      transaction.state,
      transaction.nonce,
      challenge(transaction.verifier),
    );
    return {
      url: url.toString(),
      transaction: seal(transaction, this.provider.options.encryptionKey),
    };
  }

  async callback(
    query: Record<string, unknown>,
    cookie: string,
  ): Promise<{ session: string; next: string }> {
    this.provider.assertEnabled();
    let transaction: LoginTransaction;
    try {
      transaction = unseal<LoginTransaction>(cookie, this.provider.options.encryptionKey);
      if (
        Date.now() - transaction.created > 600_000 ||
        transaction.created > Date.now() ||
        typeof query.state !== 'string' ||
        !equalSecret(query.state, transaction.state)
      )
        throw new Error('Invalid state');
    } catch {
      throw new ApiException(
        'FTISU_STATE_INVALID',
        'Phiên đăng nhập không hợp lệ hoặc đã hết hạn. Hãy thử lại.',
        400,
      );
    }
    if (query.error !== undefined) {
      if (query.iss !== undefined && query.iss !== this.provider.options.issuer)
        throw new ApiException('FTISU_ISSUER_INVALID', 'Nguồn đăng nhập không hợp lệ.', 400);
      throw new ApiException(
        'FTISU_ACCESS_DENIED',
        'Bạn đã hủy hoặc từ chối đăng nhập FTISU.',
        400,
      );
    }
    if (query.iss !== this.provider.options.issuer)
      throw new ApiException('FTISU_ISSUER_INVALID', 'Nguồn đăng nhập không hợp lệ.', 400);
    if (typeof query.code !== 'string' || !query.code || query.code.length > 4096)
      throw sessionInvalid();
    const tokens = await this.provider.exchange(query.code, transaction.verifier);
    if (!tokens.id_token)
      throw new ApiException('FTISU_ID_TOKEN_INVALID', 'FTISU không trả về ID token.', 401);
    const sub = await this.provider.verifyIdToken(
      tokens.id_token,
      transaction.nonce,
      tokens.access_token,
    );
    return { session: await this.createSession(tokens, sub), next: transaction.next };
  }

  async login(input: Record<string, unknown>): Promise<string> {
    const tokens = await this.provider.directLogin(validateFields(input, ['email', 'password']));
    const user = await this.provider.userinfo(tokens.access_token);
    return this.createSession(tokens, user.sub);
  }

  async session(
    raw: string,
    forceRefresh = false,
    action?: 'me' | 'verify' | 'change-password',
    input: Record<string, unknown> = {},
  ): Promise<FtisuSession> {
    this.provider.assertEnabled();
    if (!/^[A-Za-z0-9_-]{43}$/.test(raw)) throw sessionInvalid();
    const hash = tokenHash(raw);
    for (let attempt = 0; attempt < 3; attempt++) {
      let snapshot = await this.repository.readSession(hash);
      let stored = unseal<StoredTokens>(
        snapshot.encrypted_tokens,
        this.provider.options.encryptionKey,
      );
      if (this.needsRefresh(stored, forceRefresh)) {
        const refreshed = await this.repository.withRefreshLock<
          { row: FtisuSessionRow } | { error: ApiException }
        >(hash, async (row, manager) => {
          // Another process may already have rotated the token while we waited.
          const current = unseal<StoredTokens>(
            row.encrypted_tokens,
            this.provider.options.encryptionKey,
          );
          if (!this.needsRefresh(current, forceRefresh)) return { row };
          let tokens: ProviderTokens;
          try {
            tokens = await this.provider.refresh(current.refresh);
          } catch (error) {
            // An interrupted refresh may already have consumed the upstream token.
            // Commit local revocation; never replay it automatically.
            await manager.query('UPDATE ftisu_sessions SET revoked_at=now() WHERE id=$1', [row.id]);
            return { error: error instanceof ApiException ? error : sessionInvalid() };
          }
          const encrypted = seal(
            this.storedTokens(tokens, current.sub),
            this.provider.options.encryptionKey,
          );
          if (!(await this.repository.replaceTokens(manager, row, encrypted))) {
            // Revoked or expired during the provider call: discard the new tokens upstream too.
            await this.provider.revoke(tokens.refresh_token).catch(() => undefined);
            return { error: sessionInvalid() };
          }
          return { row: { ...row, encrypted_tokens: encrypted } };
        });
        if ('error' in refreshed) throw refreshed.error;
        snapshot = refreshed.row;
        stored = unseal<StoredTokens>(
          snapshot.encrypted_tokens,
          this.provider.options.encryptionKey,
        );
      }
      let user: FtisuUser;
      try {
        // No database transaction or session lock is held during userinfo.
        user = await this.provider.userinfo(stored.access);
        if (user.sub !== stored.sub) throw sessionInvalid();
      } catch (error) {
        if (
          invalidatesSession(error) &&
          !(await this.repository.revokeIfCurrent(hash, snapshot.encrypted_tokens))
        ) {
          // Refresh may have invalidated the old access token during userinfo.
          // Retry using the new generation; a locally revoked session fails readSession.
          continue;
        }
        throw error;
      }
      const resolved = await this.repository.withSession(hash, async (row, manager) => {
        if (row.encrypted_tokens !== snapshot.encrypted_tokens) return null;
        const account = await this.repository.syncAccount(
          manager,
          this.provider.options.issuer,
          user,
        );
        if (account.id !== row.account_id) throw sessionInvalid();
        return {
          user: toUserDto(account),
          accessToken: action
            ? undefined
            : await this.localTokens.issueAccessToken(account, row.id),
        };
      });
      if (!resolved) continue;
      if (!action) return resolved;
      let result: Record<string, unknown>;
      try {
        const body = action === 'verify' ? { token: stored.access } : input;
        // Account API calls also run outside the session transaction. Never
        // automatically replay a password change if a token rotates in flight.
        result = await this.provider.authRequest(
          action,
          body,
          action === 'verify' ? undefined : stored.access,
        );
      } catch (error) {
        if (invalidatesSession(error))
          await this.repository.revokeIfCurrent(hash, snapshot.encrypted_tokens);
        throw error;
      }
      return this.repository.withSession(hash, async (row, manager) => {
        // Check local revocation/expiry/ban again after the remote operation. A
        // refresh during it has already synced a newer identity than `user`, which
        // must not be overwritten; the action itself is never replayed.
        const account =
          row.encrypted_tokens === snapshot.encrypted_tokens
            ? await this.repository.syncAccount(manager, this.provider.options.issuer, user)
            : await this.repository.activeAccount(manager, row.account_id);
        if (account.id !== row.account_id) throw sessionInvalid();
        if (action === 'change-password') {
          // FTISU keeps the current upstream session and revokes all its other sessions.
          await manager.query(
            'UPDATE ftisu_sessions SET revoked_at=now() WHERE account_id=$1 AND id<>$2',
            [account.id, row.id],
          );
        }
        return { result, user: toUserDto(account) };
      });
    }
    throw new ApiException(
      'DEPENDENCY_UNAVAILABLE',
      'Phiên FTISU đang được cập nhật. Vui lòng thử lại.',
      503,
    );
  }

  private needsRefresh(stored: StoredTokens, force: boolean): boolean {
    return (
      stored.expires <= Date.now() + 30_000 || (force && stored.refreshed < Date.now() - 5_000)
    );
  }

  async logout(raw: string): Promise<void> {
    this.provider.assertEnabled();
    if (!raw) return;
    const encrypted = await this.repository.revoke(tokenHash(raw));
    if (encrypted) {
      const stored = unseal<StoredTokens>(encrypted, this.provider.options.encryptionKey);
      await this.provider.revoke(stored.refresh);
    }
  }

  assertBrowserOrigin(origin: string | undefined): void {
    if (origin !== new URL(this.provider.options.frontendUrl).origin) {
      throw new ApiException(
        'FTISU_ORIGIN_INVALID',
        'Yêu cầu phải được gửi từ website LaTeX Studio.',
        403,
      );
    }
  }

  assertInternal(token: string | undefined): void {
    const expected = this.config.getOrThrow<string>('ftisu.internalToken');
    if (!token || !equalSecret(token, expected))
      throw new ApiException('INTERNAL_API_FORBIDDEN', 'Internal request required', 403);
  }

  async passwordAction(
    action: 'register' | 'forgot-password' | 'reset-password',
    input: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const fields =
      action === 'register'
        ? [
            'student_code',
            'email_kind',
            'personal_email',
            'full_name',
            'password',
            'confirm_password',
          ]
        : action === 'forgot-password'
          ? ['email']
          : ['token', 'new_password', 'confirm_password'];
    const required =
      action === 'register' ? fields.filter((key) => key !== 'personal_email') : fields;
    const values = validateFields(input, required, action === 'register' ? ['personal_email'] : []);
    if (action === 'register') {
      if (
        !['UIT', 'PERSONAL'].includes(values.email_kind) ||
        (values.email_kind === 'PERSONAL' && !values.personal_email) ||
        values.password !== values.confirm_password ||
        values.password.length < 8
      ) {
        throw invalidInput();
      }
    }
    if (
      action === 'reset-password' &&
      (values.new_password !== values.confirm_password || values.new_password.length < 8)
    )
      throw invalidInput();
    return this.provider.authRequest(action, values);
  }

  async changePassword(raw: string, input: Record<string, unknown>): Promise<void> {
    const values = validateFields(input, ['current_password', 'new_password', 'confirm_password']);
    if (values.new_password !== values.confirm_password || values.new_password.length < 8)
      throw invalidInput();
    await this.session(raw, false, 'change-password', values);
  }

  private async createSession(tokens: ProviderTokens, sub: string): Promise<string> {
    try {
      const user = await this.provider.userinfo(tokens.access_token);
      if (user.sub !== sub) throw sessionInvalid();
      const session = opaqueToken();
      await this.repository.createSession({
        hash: tokenHash(session),
        user,
        issuer: this.provider.options.issuer,
        encryptedTokens: seal(this.storedTokens(tokens, sub), this.provider.options.encryptionKey),
      });
      return session;
    } catch (error) {
      // Do not leave a provider session alive after a failed local link/create.
      await this.provider.revoke(tokens.refresh_token).catch(() => undefined);
      throw error;
    }
  }

  private storedTokens(tokens: ProviderTokens, sub: string): StoredTokens {
    return {
      access: tokens.access_token,
      refresh: tokens.refresh_token,
      expires: Date.now() + tokens.expires_in * 1000,
      refreshed: Date.now(),
      sub,
    };
  }
}

function validateFields(
  input: unknown,
  required: string[],
  optional: string[] = [],
): Record<string, string> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw invalidInput();
  const record = input as Record<string, unknown>;
  if (
    required.some(
      (key) => typeof record[key] !== 'string' || !record[key] || record[key].length > 4096,
    )
  )
    throw invalidInput();
  return Object.fromEntries(
    [...required, ...optional]
      .filter((key) => typeof record[key] === 'string' && record[key].length <= 4096)
      .map((key) => [key, record[key] as string]),
  );
}
function invalidInput(): ApiException {
  return new ApiException('VALIDATION_FAILED', 'Thông tin yêu cầu FTISU chưa hợp lệ.', 400);
}
