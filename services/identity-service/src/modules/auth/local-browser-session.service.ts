import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Response } from 'express';
import { isAccountBanned } from '../../database/entities/account.orm-entity';
import { ApiException } from '../../shared/http/api-exception';
import type { UserDto } from '../users/dto/user.dto';
import { toUserDto } from '../users/users.service';
import { AuthRepository } from './auth.repository';
import { AuthService } from './auth.service';
import { TokenService } from './token.service';

export const LOCAL_SESSION_COOKIE = 'aio_session';
const SESSION_PATTERN = /^[A-Za-z0-9_-]{43}$/;
export function localSessionCookie(header?: string): string {
  const cookies = (header ?? '')
    .split(';')
    .map((part) => part.trim())
    .filter((part) => part.startsWith(`${LOCAL_SESSION_COOKIE}=`));
  const value = cookies.length === 1 ? cookies[0].slice(LOCAL_SESSION_COOKIE.length + 1) : '';
  return SESSION_PATTERN.test(value) ? value : '';
}

/** Browser sessions keep refresh-token rotation out of localStorage in BOTH modes. */
@Injectable()
export class LocalBrowserSessionService {
  constructor(
    private readonly accounts: AuthRepository,
    private readonly auth: AuthService,
    private readonly tokens: TokenService,
    private readonly config: ConfigService,
  ) {}

  async establish(accessToken: string, remember: boolean, response: Response): Promise<void> {
    const account = await this.auth.authenticateAccessToken(accessToken);
    const claims = await this.tokens.verifyAccessToken(accessToken);
    const raw = this.tokens.generateOpaqueToken(32);
    const expiresAt = this.tokens.refreshExpiresAt();
    if (
      !(await this.accounts.createBrowserSession({
        accountId: account.id,
        sessionId: claims.sid,
        tokenHash: this.tokens.hashOpaqueToken(raw),
        scope: claims.scope ?? 'openid profile email',
        expiresAt,
      }))
    )
      throw invalidSession();
    response.cookie(LOCAL_SESSION_COOKIE, raw, {
      httpOnly: true,
      secure: this.config.get<string>('nodeEnv') === 'production',
      sameSite: 'lax',
      path: '/',
      ...(remember ? { maxAge: Math.max(0, expiresAt.getTime() - Date.now()) } : {}),
    });
    response.clearCookie('ftisu_session', { path: '/api' });
    response.clearCookie('ftisu_oauth', { path: '/api/auth/ftisu/callback' });
  }

  async resolve(raw: string): Promise<{ user: UserDto; accessToken: string }> {
    if (!SESSION_PATTERN.test(raw) || this.config.get<string>('auth.provider') === 'ftisu')
      throw invalidSession();
    const session = await this.accounts.readBrowserSession(this.tokens.hashOpaqueToken(raw));
    if (!session) throw invalidSession();
    const account = await this.accounts.findAccountById(session.accountId);
    if (!account || account.authProvider !== 'local' || isAccountBanned(account))
      throw invalidSession();
    return {
      user: toUserDto(account),
      accessToken: await this.tokens.issueAccessToken(account, session.sessionId, session.scope),
    };
  }

  async logout(raw: string): Promise<void> {
    if (SESSION_PATTERN.test(raw))
      await this.accounts.revokeBrowserSession(this.tokens.hashOpaqueToken(raw));
  }

  assertOrigin(origin?: string): void {
    const allowed = [
      new URL(this.config.getOrThrow<string>('frontendUrl')).origin,
      ...(this.config.get<string[]>('corsOrigins') ?? []),
    ];
    let canonicalOrigin: string | undefined;
    try {
      const parsed = new URL(origin ?? '');
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:')
        canonicalOrigin = parsed.origin;
    } catch {
      // Missing, opaque and malformed origins must fail the same check.
    }
    if (!origin || canonicalOrigin !== origin || !allowed.includes(origin)) {
      throw new ApiException(
        'CORS_ORIGIN_NOT_ALLOWED',
        'The request must come from the AIO website.',
        403,
      );
    }
  }

  clearCookies(response: Response): void {
    response.clearCookie(LOCAL_SESSION_COOKIE, { path: '/' });
    response.clearCookie('ftisu_session', { path: '/api' });
    response.clearCookie('ftisu_oauth', { path: '/api/auth/ftisu/callback' });
  }
}

function invalidSession(): ApiException {
  return new ApiException(
    'AUTH_ACCESS_TOKEN_INVALID',
    'The session expired or was revoked. Please sign in again.',
    401,
  );
}
