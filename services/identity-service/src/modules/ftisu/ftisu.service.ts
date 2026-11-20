import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiException } from '../../shared/http/api-exception';
import { TokenService } from '../auth/token.service';
import type { UserDto } from '../users/dto/user.dto';
import { toUserDto } from '../users/users.service';
import type { FtisuCallbackQueryDto } from './dto/ftisu-callback-query.dto';
import type { FtisuChangePasswordRequestDto } from './dto/ftisu-change-password-request.dto';
import type { FtisuConfigurationDto } from './dto/ftisu-configuration.dto';
import type { FtisuForgotPasswordRequestDto } from './dto/ftisu-forgot-password-request.dto';
import type { FtisuLoginRequestDto } from './dto/ftisu-login-request.dto';
import type { FtisuRegisterRequestDto } from './dto/ftisu-register-request.dto';
import type { FtisuResetPasswordRequestDto } from './dto/ftisu-reset-password-request.dto';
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
  link?: { accountId: string; sessionId: string };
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

@Injectable()
export class FtisuService {
  constructor(
    readonly provider: FtisuProvider,
    private readonly repository: FtisuRepository,
    private readonly localTokens: TokenService,
    private readonly config: ConfigService,
  ) {}

  status(): FtisuConfigurationDto {
    return {
      enabled: this.provider.options.enabled,
      directAuthEnabled: this.provider.options.enabled && this.provider.options.directAuth,
      issuer: this.provider.options.issuer,
      redirectUri: this.provider.options.redirectUri,
      accountUrl: `${this.provider.options.issuer}/dashboard`,
    };
  }

  async start(
    next: unknown,
    link?: { accountId: string; sessionId: string },
  ): Promise<{ url: string; transaction: string }> {
    this.provider.assertEnabled();
    const transaction: LoginTransaction = {
      state: opaqueToken(),
      nonce: opaqueToken(),
      verifier: opaqueToken(),
      next: safeNext(next, this.provider.options.frontendUrl),
      created: Date.now(),
      ...(link ? { link } : {}),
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
    query: FtisuCallbackQueryDto,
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
        'The sign-in session is invalid or expired. Please try again.',
        400,
      );
    }
    if (query.error !== undefined) {
      if (query.iss !== undefined && query.iss !== this.provider.options.issuer)
        throw new ApiException('FTISU_ISSUER_INVALID', 'The sign-in source is invalid.', 400);
      throw new ApiException(
        'FTISU_ACCESS_DENIED',
        'You cancelled or declined the FTISU sign-in.',
        400,
      );
    }
    if (query.iss !== this.provider.options.issuer)
      throw new ApiException('FTISU_ISSUER_INVALID', 'The sign-in source is invalid.', 400);
    if (typeof query.code !== 'string' || !query.code || query.code.length > 4096)
      throw sessionInvalid();
    const tokens = await this.provider.exchange(query.code, transaction.verifier);
    if (!tokens.id_token)
      throw new ApiException('FTISU_ID_TOKEN_INVALID', 'FTISU returned no ID token.', 401);
    const sub = await this.provider.verifyIdToken(
      tokens.id_token,
      transaction.nonce,
      tokens.access_token,
    );
    return {
      session: await this.createSession(tokens, sub, transaction.link),
      next: transaction.next,
    };
  }

  async login(input: FtisuLoginRequestDto): Promise<string> {
    const tokens = await this.provider.directLogin({
      email: input.email,
      password: input.password,
    });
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
      'The FTISU session is being updated. Please try again.',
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
        'The request must come from the LaTeX Studio website.',
        403,
      );
    }
  }

  assertInternal(token: string | undefined): void {
    const expected = this.config.getOrThrow<string>('ftisu.internalToken');
    if (!token || !equalSecret(token, expected))
      throw new ApiException('INTERNAL_API_FORBIDDEN', 'Internal request required', 403);
  }

  /** Field names are FTISU's; `personal_email` is dropped by JSON when absent. */
  async register(input: FtisuRegisterRequestDto): Promise<void> {
    if (input.password !== input.confirm_password) throw invalidInput();
    await this.provider.authRequest('register', {
      student_code: input.student_code,
      email_kind: input.email_kind,
      personal_email: input.personal_email,
      full_name: input.full_name,
      password: input.password,
      confirm_password: input.confirm_password,
    });
  }

  async forgotPassword(input: FtisuForgotPasswordRequestDto): Promise<void> {
    await this.provider.authRequest('forgot-password', { email: input.email });
  }

  async resetPassword(input: FtisuResetPasswordRequestDto): Promise<void> {
    if (input.new_password !== input.confirm_password) throw invalidInput();
    await this.provider.authRequest('reset-password', {
      token: input.token,
      new_password: input.new_password,
      confirm_password: input.confirm_password,
    });
  }

  async changePassword(raw: string, input: FtisuChangePasswordRequestDto): Promise<void> {
    if (input.new_password !== input.confirm_password) throw invalidInput();
    await this.session(raw, false, 'change-password', {
      current_password: input.current_password,
      new_password: input.new_password,
      confirm_password: input.confirm_password,
    });
  }

  private async createSession(
    tokens: ProviderTokens,
    sub: string,
    link?: { accountId: string; sessionId: string },
  ): Promise<string> {
    try {
      const user = await this.provider.userinfo(tokens.access_token);
      if (user.sub !== sub) throw sessionInvalid();
      const session = opaqueToken();
      await this.repository.createSession({
        hash: tokenHash(session),
        user,
        issuer: this.provider.options.issuer,
        encryptedTokens: seal(this.storedTokens(tokens, sub), this.provider.options.encryptionKey),
        ...(link ? { link } : {}),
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

/** Field formats are checked by the request DTOs; this covers the cross-field rule. */
function invalidInput(): ApiException {
  return new ApiException('VALIDATION_FAILED', 'The FTISU request details are invalid.', 400);
}
