import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  randomBytes,
} from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import type { AccountOrmEntity, AccountRole } from '../../database/entities/account.orm-entity';
import { academicRoleOf } from '../users/users.service';
import { identityRolesOf } from './identity-user';

export interface AccessTokenPayload {
  sub: string;
  email: string;
  /** Display name, so other services can show who owns or shares a resource. */
  name: string;
  role: AccountRole;
  /** Shared local/FTISU academic role; lecturer assignment grants PDF review only. */
  academicRole?: 'student' | 'advisor';
  sid: string;
  typ: 'access';
  scope?: string;
  exp?: number;
  iat?: number;
  client_id?: string;
}

@Injectable()
export class TokenService {
  private readonly publicSigningKey: string;
  private readonly privateSigningKey: string;
  private readonly signingKeyId: string;

  constructor(
    private readonly jwt: JwtService,
    private readonly config: ConfigService,
  ) {
    const configured = this.config.get?.<string>('auth.signingPrivateKey');
    if (
      !configured &&
      this.config.get?.<string>('nodeEnv') === 'production' &&
      this.config.get?.<string>('auth.provider') !== 'ftisu'
    ) {
      throw new Error(
        'Production local auth requires a persistent LOCAL_AUTH_SIGNING_PRIVATE_KEY or LOCAL_AUTH_SIGNING_KEY_FILE',
      );
    }
    const key = configured
      ? createPrivateKey(configured.replace(/\\n/g, '\n'))
      : generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey;
    if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') {
      throw new Error('Local auth signing key must be an EC P-256 private key');
    }
    this.privateSigningKey = key.export({ format: 'pem', type: 'pkcs8' }).toString();
    this.publicSigningKey = createPublicKey(key).export({ format: 'pem', type: 'spki' }).toString();
    this.signingKeyId = createHash('sha256')
      .update(this.publicSigningKey)
      .digest('base64url')
      .slice(0, 24);
  }

  /** Public local tokens use the same ES256 algorithm and TokenSet as FTISU.
   * Internal AIO bearers remain separate and are never confused with LMS tokens.
   */
  async issuePublicAccessToken(
    account: AccountOrmEntity,
    sessionId: string,
    scope = 'openid profile email',
  ): Promise<string> {
    return this.jwt.signAsync(
      {
        typ: 'access',
        sid: sessionId,
        scope,
        roles: identityRolesOf(account),
        client_id: this.config.get<string>('auth.clientId') ?? 'aio-local',
      },
      {
        privateKey: this.privateSigningKey,
        algorithm: 'ES256',
        keyid: this.signingKeyId,
        header: { alg: 'ES256', typ: 'at+jwt', kid: this.signingKeyId },
        subject: account.id,
        issuer:
          this.config.get<string>('auth.issuer') ?? this.config.getOrThrow<string>('jwt.issuer'),
        audience: this.config.get<string>('auth.clientId') ?? 'aio-local',
        expiresIn: 900,
      },
    );
  }

  publicKeys(): {
    keys: {
      kty: string;
      crv: string;
      x: string;
      y: string;
      kid: string;
      alg: string;
      use: string;
    }[];
  } {
    const jwk = createPublicKey(this.publicSigningKey).export({ format: 'jwk' });
    return {
      keys: [
        {
          kty: 'EC',
          crv: 'P-256',
          x: jwk.x!,
          y: jwk.y!,
          kid: this.signingKeyId,
          alg: 'ES256',
          use: 'sig',
        },
      ],
    };
  }

  async issueAccessToken(
    account: AccountOrmEntity,
    sessionId: string,
    scope = 'openid profile email',
  ): Promise<string> {
    const academicRole = academicRoleOf(account);
    return this.jwt.signAsync(
      {
        email: account.email,
        name: `${account.firstName} ${account.lastName}`.trim(),
        role: account.role,
        ...(academicRole ? { academicRole } : {}),
        sid: sessionId,
        typ: 'access',
        scope,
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
    const decoded = this.jwt.decode<{ header?: { alg?: string; kid?: string } } | null>(token, {
      complete: true,
    });
    if (decoded?.header?.alg === 'ES256') {
      if (decoded.header.kid !== this.signingKeyId) throw new Error('Unknown local signing key');
      return this.jwt.verifyAsync<AccessTokenPayload>(token, {
        publicKey: this.publicSigningKey,
        algorithms: ['ES256'],
        issuer:
          this.config.get<string>('auth.issuer') ?? this.config.getOrThrow<string>('jwt.issuer'),
        audience: this.config.get<string>('auth.clientId') ?? 'aio-local',
      });
    }
    return this.jwt.verifyAsync<AccessTokenPayload>(token, {
      algorithms: ['HS256'],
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
