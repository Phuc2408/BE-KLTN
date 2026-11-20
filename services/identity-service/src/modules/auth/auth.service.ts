import { randomUUID } from 'node:crypto';
import { HttpStatus, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AccountOrmEntity, isAccountBanned } from '../../database/entities/account.orm-entity';
import { ApiException } from '../../shared/http/api-exception';
import type { ClientContext } from '../../shared/http/client-context';
import type { MessageResponseDto } from '../../shared/dto/message-response.dto';
import { AuthRepository } from './auth.repository';
import type { LoginResponseDto } from './dto/login-response.dto';
import type { RefreshResponseDto } from './dto/refresh-response.dto';
import type { RegisterRequestDto } from './dto/register-request.dto';
import type { RegisterResponseDto } from './dto/register-response.dto';
import { PasswordHasher } from './password-hasher';
import { TokenService } from './token.service';
import { AuthMailService } from './auth-mail.service';
import { identityRolesOf } from './identity-user';

@Injectable()
export class AuthService {
  constructor(
    private readonly repository: AuthRepository,
    private readonly passwordHasher: PasswordHasher,
    private readonly tokens: TokenService,
    private readonly config: ConfigService,
    private readonly mail: AuthMailService,
  ) {}

  async register(
    input: RegisterRequestDto & { studentCode?: string },
  ): Promise<RegisterResponseDto> {
    this.assertLocalEnabled();
    const { firstName, lastName } = splitFullName(input.fullName);
    const account = await this.repository.createAccount({
      email: input.email.trim().toLowerCase(),
      passwordHash: await this.passwordHasher.hash(input.password),
      firstName,
      lastName,
      identityFullName: input.fullName.trim(),
      ...(input.studentCode ? { studentCode: input.studentCode } : {}),
    });
    if (!account) {
      throw new ApiException(
        'EMAIL_ALREADY_EXISTS',
        'An account with this email or student ID already exists.',
        HttpStatus.CONFLICT,
      );
    }
    return { success: true, message: 'Account created', userId: account.id };
  }

  async login(
    email: string,
    password: string,
    context: ClientContext,
    scope = 'openid profile email',
  ): Promise<LoginResponseDto> {
    this.assertLocalEnabled();
    const account = await this.repository.findAccountByEmail(email.trim().toLowerCase());
    if (
      !account ||
      account.authProvider === 'ftisu' ||
      !(await this.passwordHasher.verify(password, account.passwordHash))
    ) {
      throw new ApiException(
        'AUTH_INVALID_CREDENTIALS',
        'Email or password is incorrect',
        HttpStatus.UNAUTHORIZED,
      );
    }
    this.assertAccountAvailable(account);

    const now = new Date();
    const sessionId = randomUUID();
    const refreshToken = this.tokens.generateOpaqueToken();
    await this.repository.createRefreshSession({
      id: sessionId,
      familyId: randomUUID(),
      accountId: account.id,
      tokenHash: this.tokens.hashOpaqueToken(refreshToken),
      expiresAt: this.tokens.refreshExpiresAt(now),
      context,
      scope,
    });
    await this.repository.recordLogin(account.id, now);

    return {
      success: true,
      message: 'Signed in',
      accessToken: await this.tokens.issueAccessToken(account, sessionId, scope),
      refreshToken,
      userId: account.id,
    };
  }

  async refresh(currentRefreshToken: string, context: ClientContext): Promise<RefreshResponseDto> {
    this.assertLocalEnabled();
    const now = new Date();
    const refreshToken = this.tokens.generateOpaqueToken();
    const result = await this.repository.rotateRefreshSession({
      currentTokenHash: this.tokens.hashOpaqueToken(currentRefreshToken),
      next: {
        id: randomUUID(),
        tokenHash: this.tokens.hashOpaqueToken(refreshToken),
        expiresAt: this.tokens.refreshExpiresAt(now),
        context,
      },
      now,
    });

    if (result.kind === 'reused') {
      throw new ApiException(
        'AUTH_REFRESH_TOKEN_REUSED',
        'Refresh token reuse was detected; the session family was revoked',
        HttpStatus.UNAUTHORIZED,
      );
    }
    if (result.kind === 'banned') {
      throw this.bannedException(result.bannedUntil);
    }
    if (result.kind === 'invalid') {
      throw new ApiException(
        'AUTH_REFRESH_TOKEN_INVALID',
        'Refresh token is expired, revoked, or invalid',
        HttpStatus.UNAUTHORIZED,
      );
    }

    return {
      accessToken: await this.tokens.issueAccessToken(
        result.account,
        result.sessionId,
        result.scope,
      ),
      refreshToken,
    };
  }

  async logout(refreshToken: string, accountId: string): Promise<void> {
    const revoked = await this.repository.revokeRefreshSession(
      this.tokens.hashOpaqueToken(refreshToken),
      accountId,
      new Date(),
    );
    if (!revoked) {
      throw new ApiException(
        'AUTH_REFRESH_TOKEN_INVALID',
        'Refresh token is expired, revoked, or invalid',
        HttpStatus.UNAUTHORIZED,
      );
    }
  }

  async forgotPassword(
    email: string,
    context: ClientContext,
    requireDelivery = false,
  ): Promise<MessageResponseDto> {
    this.assertLocalEnabled();
    if (requireDelivery && !this.mail.configured()) {
      throw new ApiException(
        'TEMPORARILY_UNAVAILABLE',
        'The password recovery email service is not ready.',
        503,
      );
    }
    const message = 'If that email exists, password reset instructions have been created';
    const account = await this.repository.findAccountByEmail(email.trim().toLowerCase());
    if (
      !account ||
      account.authProvider === 'ftisu' ||
      (requireDelivery && !identityRolesOf(account).includes('Student'))
    )
      return { success: true, message };

    const token = this.tokens.generateOpaqueToken(32);
    const now = new Date();
    await this.repository.createPasswordReset({
      accountId: account.id,
      tokenHash: this.tokens.hashOpaqueToken(token),
      expiresAt: this.tokens.passwordResetExpiresAt(now),
      now,
      context,
    });

    const resetUrl = new URL(
      `/auth/reset-password/${encodeURIComponent(token)}`,
      this.config.getOrThrow<string>('frontendUrl'),
    ).toString();
    if (this.mail.configured()) {
      try {
        await this.mail.sendPasswordReset(account.email, resetUrl);
      } catch {
        // Keep the same public response for existing and unknown addresses.
        // Never log the email payload, recovery URL, token or SMTP credentials.
        console.error('Password reset email delivery failed');
      }
    }

    const showResetUrl = this.config.get<boolean>('returnPasswordResetUrl') === true;
    return {
      success: true,
      message,
      ...(showResetUrl
        ? {
            resetUrl,
          }
        : {}),
    };
  }

  async resetPassword(
    token: string,
    password: string,
    context: ClientContext,
  ): Promise<MessageResponseDto> {
    this.assertLocalEnabled();
    const consumed = await this.repository.consumePasswordReset({
      tokenHash: this.tokens.hashOpaqueToken(token),
      passwordHash: await this.passwordHasher.hash(password),
      now: new Date(),
      context,
    });
    if (!consumed) {
      throw new ApiException(
        'PASSWORD_RESET_EXPIRED',
        'Password reset token is expired or has already been used',
        HttpStatus.GONE,
      );
    }
    return { success: true, message: 'Password changed; all sessions were revoked' };
  }

  /** Used by `AccessTokenGuard` to resolve the caller on every guarded route. */
  async authenticateAccessToken(token: string): Promise<AccountOrmEntity> {
    try {
      const payload = await this.tokens.verifyAccessToken(token);
      if (payload.typ !== 'access' || !payload.sub) throw new Error('Unexpected token type');
      const account = await this.repository.findAccountById(payload.sub);
      if (!account) throw new Error('Account no longer exists');
      if (account.authProvider === 'local' && this.config.get<string>('auth.provider') === 'ftisu')
        throw new Error('FTISU authentication is required');
      this.assertAccountAvailable(account);
      if (
        !payload.sid ||
        !(await this.repository.isSessionActive(payload.sid, account.id, account.authProvider))
      ) {
        throw new Error('Session was revoked');
      }
      return account;
    } catch (error: unknown) {
      if (error instanceof ApiException) throw error;
      throw new ApiException(
        'AUTH_ACCESS_TOKEN_INVALID',
        'Access token is expired or invalid',
        HttpStatus.UNAUTHORIZED,
      );
    }
  }

  private assertAccountAvailable(account: AccountOrmEntity): void {
    if (isAccountBanned(account)) throw this.bannedException(account.bannedUntil);
  }

  private assertLocalEnabled(): void {
    if (this.config.get<string>('auth.provider') === 'ftisu') {
      throw new ApiException('UNAUTHORIZED_CLIENT', 'Sign in with your FTISU account.', 403);
    }
  }

  private bannedException(bannedUntil: Date | null): ApiException {
    return new ApiException('ACCOUNT_BANNED', 'This account is banned', HttpStatus.LOCKED, {
      bannedUntil: bannedUntil?.toISOString() ?? null,
    });
  }
}

function splitFullName(fullName: string): { firstName: string; lastName: string } {
  const parts = fullName.trim().split(/\s+/);
  // Legacy AIO display columns are bounded; identity_full_name retains the
  // exact canonical name independently, including a long single-word name.
  return { firstName: parts.shift()!.slice(0, 60), lastName: parts.join(' ').slice(0, 60) };
}
