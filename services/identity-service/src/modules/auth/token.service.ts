import { createHash, randomBytes } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import type { AccountOrmEntity, AccountRole } from '../../database/entities/account.orm-entity';
import { academicRoleOf } from '../users/users.service';

export interface AccessTokenPayload {
  sub: string;
  email: string;
  /** Display name, so other services can show who owns or shares a resource. */
  name: string;
  role: AccountRole;
  /** FTISU accounts only; project-service lets advisors run conferences. */
  academicRole?: 'student' | 'advisor';
  sid: string;
  typ: 'access';
}

@Injectable()
export class TokenService {
  constructor(
    private readonly jwt: JwtService,
    private readonly config: ConfigService,
  ) {}

  async issueAccessToken(account: AccountOrmEntity, sessionId: string): Promise<string> {
    const academicRole = academicRoleOf(account);
    return this.jwt.signAsync(
      {
        email: account.email,
        name: `${account.firstName} ${account.lastName}`.trim(),
        role: account.role,
        ...(academicRole ? { academicRole } : {}),
        sid: sessionId,
        typ: 'access',
      },
      {
        subject: account.id,
        secret: this.config.getOrThrow<string>('jwt.accessSecret'),
        issuer: this.config.getOrThrow<string>('jwt.issuer'),
        audience: this.config.getOrThrow<string>('jwt.audience'),
        expiresIn: this.config.getOrThrow<number>('jwt.accessTtlSeconds'),
      },
    );
  }

  async verifyAccessToken(token: string): Promise<AccessTokenPayload> {
    return this.jwt.verifyAsync<AccessTokenPayload>(token, {
      secret: this.config.getOrThrow<string>('jwt.accessSecret'),
      issuer: this.config.getOrThrow<string>('jwt.issuer'),
      audience: this.config.getOrThrow<string>('jwt.audience'),
    });
  }

  generateOpaqueToken(bytes = 48): string {
    return randomBytes(bytes).toString('base64url');
  }

  hashOpaqueToken(token: string): string {
    return createHash('sha256').update(token).digest('hex');
  }

  refreshExpiresAt(now = new Date()): Date {
    const days = this.config.getOrThrow<number>('jwt.refreshTtlDays');
    return new Date(now.getTime() + days * 24 * 60 * 60 * 1000);
  }

  passwordResetExpiresAt(now = new Date()): Date {
    const minutes = this.config.getOrThrow<number>('jwt.passwordResetTtlMinutes');
    return new Date(now.getTime() + minutes * 60 * 1000);
  }
}
