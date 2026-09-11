import { randomUUID } from 'node:crypto';
import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Account } from '../domain/account';
import { isAccountBanned } from '../domain/account';
import {
  IDENTITY_REPOSITORY,
  type ClientContext,
  type IdentityRepository,
} from '../domain/identity.repository';
import { PasswordHasher } from '../infrastructure/security/password-hasher';
import { TokenService } from '../infrastructure/security/token.service';
import { ApiException } from '../../../shared/http/api-exception';

interface PublicUser {
  id: string;
  first_name: string;
  last_name: string;
  email: string;
  role: 'user' | 'admin';
}

@Injectable()
export class IdentityService {
  constructor(
    @Inject(IDENTITY_REPOSITORY) private readonly repository: IdentityRepository,
    private readonly passwordHasher: PasswordHasher,
    private readonly tokens: TokenService,
    private readonly config: ConfigService,
  ) {}

  async register(input: {
    fullName: string;
    email: string;
    password: string;
  }): Promise<{ success: true; message: string; userId: string }> {
    const { firstName, lastName } = this.splitFullName(input.fullName);
    const account = await this.repository.createAccount({
      email: input.email.trim().toLowerCase(),
      passwordHash: await this.passwordHasher.hash(input.password),
      firstName,
      lastName,
    });
    if (!account) {
      throw new ApiException(
        'EMAIL_ALREADY_EXISTS',
        'An account with this email already exists',
        HttpStatus.CONFLICT,
      );
    }
    return { success: true, message: 'Account created', userId: account.id };
  }

  async login(
    email: string,
    password: string,
    context: ClientContext,
  ): Promise<{
    success: true;
    message: string;
    accessToken: string;
    refreshToken: string;
    userId: string;
  }> {
    const account = await this.repository.findAccountByEmail(email.trim().toLowerCase());
    if (!account || !(await this.passwordHasher.verify(password, account.passwordHash))) {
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
    });
    await this.repository.recordLogin(account.id, now);

    return {
      success: true,
      message: 'Signed in',
      accessToken: await this.tokens.issueAccessToken(account, sessionId),
      refreshToken,
      userId: account.id,
    };
  }

  async refresh(
    currentRefreshToken: string,
    context: ClientContext,
  ): Promise<{ accessToken: string; refreshToken: string }> {
    const now = new Date();
    const refreshToken = this.tokens.generateOpaqueToken();
    const nextSessionId = randomUUID();
    const result = await this.repository.rotateRefreshSession({
      currentTokenHash: this.tokens.hashOpaqueToken(currentRefreshToken),
      next: {
        id: nextSessionId,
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
      accessToken: await this.tokens.issueAccessToken(result.account, result.sessionId),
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
  ): Promise<{ success: true; message: string; resetUrl?: string }> {
    const message = 'If that email exists, password reset instructions have been created';
    const account = await this.repository.findAccountByEmail(email.trim().toLowerCase());
    if (!account) return { success: true, message };

    const token = this.tokens.generateOpaqueToken(32);
    const now = new Date();
    await this.repository.createPasswordReset({
      accountId: account.id,
      tokenHash: this.tokens.hashOpaqueToken(token),
      expiresAt: this.tokens.passwordResetExpiresAt(now),
      now,
      context,
    });

    const showResetUrl = this.config.get<boolean>('returnPasswordResetUrl') === true;
    return {
      success: true,
      message,
      ...(showResetUrl
        ? {
            resetUrl: `${this.config.getOrThrow<string>('frontendUrl')}/reset-password?token=${token}`,
          }
        : {}),
    };
  }

  async resetPassword(
    token: string,
    password: string,
    context: ClientContext,
  ): Promise<{ success: true; message: string }> {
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

  async authenticateAccessToken(token: string): Promise<Account> {
    try {
      const payload = await this.tokens.verifyAccessToken(token);
      if (payload.typ !== 'access' || !payload.sub) throw new Error('Unexpected token type');
      const account = await this.repository.findAccountById(payload.sub);
      if (!account) throw new Error('Account no longer exists');
      this.assertAccountAvailable(account);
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

  profile(account: Account): { success: true; message: string; data: PublicUser } {
    return { success: true, message: 'Profile retrieved', data: this.toPublicUser(account) };
  }

  async updateProfile(
    accountId: string,
    firstName: string,
    lastName: string,
  ): Promise<{ success: true; message: string; data: PublicUser }> {
    const account = await this.repository.updateProfile(
      accountId,
      firstName.trim(),
      lastName.trim(),
    );
    return { success: true, message: 'Profile updated', data: this.toPublicUser(account) };
  }

  private assertAccountAvailable(account: Account): void {
    if (isAccountBanned(account)) throw this.bannedException(account.bannedUntil);
  }

  private bannedException(bannedUntil: Date | null): ApiException {
    return new ApiException('ACCOUNT_BANNED', 'This account is banned', HttpStatus.LOCKED, {
      bannedUntil: bannedUntil?.toISOString() ?? null,
    });
  }

  private splitFullName(fullName: string): { firstName: string; lastName: string } {
    const parts = fullName.trim().split(/\s+/);
    return { firstName: parts.shift()!, lastName: parts.join(' ') };
  }

  private toPublicUser(account: Account): PublicUser {
    return {
      id: account.id,
      first_name: account.firstName,
      last_name: account.lastName,
      email: account.email,
      role: account.role,
    };
  }
}
