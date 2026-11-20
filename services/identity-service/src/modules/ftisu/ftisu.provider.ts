import { createHash, createPublicKey, type JsonWebKey } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { ApiException } from '../../shared/http/api-exception';
import type { FtisuConfig } from './ftisu.config';
import { equalSecret } from './ftisu.crypto';

export interface ProviderTokens {
  access_token: string;
  refresh_token: string;
  token_type: string;
  expires_in: number;
  scope: string;
  id_token?: string;
}
export interface FtisuUser {
  sub: string;
  name?: string | null;
  email?: string | null;
  email_verified?: boolean;
  roles?: string[];
  permissions?: string[];
}
interface Discovery {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  userinfo_endpoint: string;
  revocation_endpoint: string;
  jwks_uri: string;
}
interface SigningKey extends JsonWebKey {
  kid?: string;
  use?: string;
  alg?: string;
}

const REQUESTED_SCOPE = 'openid profile email';

@Injectable()
export class FtisuProvider {
  readonly options: FtisuConfig;
  private discoveryCache?: { value: Discovery; until: number };
  private keys?: { value: SigningKey[]; until: number };

  constructor(
    config: ConfigService,
    private readonly jwt: JwtService,
  ) {
    this.options = config.getOrThrow<FtisuConfig>('ftisu');
  }

  assertEnabled(): void {
    if (!this.options.enabled)
      throw new ApiException('FTISU_NOT_CONFIGURED', 'FTISU sign-in is not available yet.', 503);
  }

  async discovery(): Promise<Discovery> {
    this.assertEnabled();
    if (this.discoveryCache && this.discoveryCache.until > Date.now())
      return this.discoveryCache.value;
    const value = await this.fetchJson<Discovery>(
      `${this.options.issuer}/.well-known/openid-configuration`,
    );
    if (value.issuer !== this.options.issuer) throw providerUnavailable();
    for (const key of [
      'authorization_endpoint',
      'token_endpoint',
      'userinfo_endpoint',
      'revocation_endpoint',
      'jwks_uri',
    ] as const) {
      if (typeof value[key] !== 'string' || new URL(value[key]).origin !== this.options.issuer)
        throw providerUnavailable();
    }
    this.discoveryCache = { value, until: Date.now() + 300_000 };
    return value;
  }

  async authorizationUrl(state: string, nonce: string, codeChallenge: string): Promise<URL> {
    const url = new URL((await this.discovery()).authorization_endpoint);
    url.search = new URLSearchParams({
      response_type: 'code',
      client_id: this.options.clientId,
      redirect_uri: this.options.redirectUri,
      scope: REQUESTED_SCOPE,
      state,
      nonce,
      code_challenge: codeChallenge,
      code_challenge_method: 'S256',
    }).toString();
    return url;
  }

  async exchange(code: string, verifier: string): Promise<ProviderTokens> {
    const value = await this.fetchJson<ProviderTokens>((await this.discovery()).token_endpoint, {
      method: 'POST',
      headers: this.clientHeaders('application/x-www-form-urlencoded'),
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        code_verifier: verifier,
        redirect_uri: this.options.redirectUri,
      }).toString(),
    });
    return this.validateTokens(value);
  }

  async refresh(refreshToken: string): Promise<ProviderTokens> {
    const value = await this.fetchJson<Partial<ProviderTokens>>(
      (await this.discovery()).token_endpoint,
      {
        method: 'POST',
        headers: this.clientHeaders('application/x-www-form-urlencoded'),
        body: new URLSearchParams({
          grant_type: 'refresh_token',
          refresh_token: refreshToken,
        }).toString(),
      },
    );
    // FTISU's contract is stricter than optional RFC 6749 rotation: every
    // refresh returns a NEW single-use token. Never replay the consumed token.
    const tokens = this.validateTokens(value as ProviderTokens);
    if (equalSecret(tokens.refresh_token, refreshToken)) throw providerUnavailable();
    return tokens;
  }

  async userinfo(accessToken: string): Promise<FtisuUser> {
    const user = await this.fetchJson<FtisuUser>((await this.discovery()).userinfo_endpoint, {
      headers: { authorization: `Bearer ${accessToken}` },
    });
    if (
      typeof user.sub !== 'string' ||
      !user.sub ||
      user.sub.length > 512 ||
      (user.name !== undefined && user.name !== null && typeof user.name !== 'string') ||
      (user.email !== undefined && user.email !== null && typeof user.email !== 'string') ||
      (user.email_verified !== undefined && typeof user.email_verified !== 'boolean') ||
      (user.permissions !== undefined &&
        (!Array.isArray(user.permissions) ||
          user.permissions.some((permission) => typeof permission !== 'string'))) ||
      (user.roles !== undefined &&
        (!Array.isArray(user.roles) ||
          user.roles.some((role) => !['Admin', 'Staff', 'Lecturer', 'Student'].includes(role))))
    ) {
      throw new ApiException('FTISU_INVALID_IDENTITY', 'FTISU returned an invalid identity.', 401);
    }
    return user;
  }

  async verifyIdToken(token: string, nonce: string, accessToken: string): Promise<string> {
    try {
      const decoded: { header?: { alg?: string; kid?: string } } | null = this.jwt.decode(token, {
        complete: true,
      });
      const header = decoded?.header;
      if (header?.alg !== 'ES256' || !header.kid) throw new Error('Unexpected ID token header');
      const key = await this.signingKey(header.kid);
      const publicKey = createPublicKey({ key, format: 'jwk' })
        .export({ format: 'pem', type: 'spki' })
        .toString();
      const claims = await this.jwt.verifyAsync<Record<string, unknown>>(token, {
        publicKey,
        algorithms: ['ES256'],
        issuer: this.options.issuer,
        audience: this.options.clientId,
        clockTolerance: 5,
      });
      if (
        typeof claims.sub !== 'string' ||
        !claims.sub ||
        typeof claims.exp !== 'number' ||
        typeof claims.iat !== 'number' ||
        claims.iat > Date.now() / 1000 + 5 ||
        Date.now() / 1000 - claims.iat > 600 ||
        typeof claims.nonce !== 'string' ||
        !equalSecret(claims.nonce, nonce) ||
        (Array.isArray(claims.aud) &&
          claims.aud.length > 1 &&
          claims.azp !== this.options.clientId) ||
        (claims.azp !== undefined && claims.azp !== this.options.clientId)
      )
        throw new Error('Invalid claims');
      if (claims.at_hash !== undefined) {
        const expected = createHash('sha256')
          .update(accessToken)
          .digest()
          .subarray(0, 16)
          .toString('base64url');
        if (typeof claims.at_hash !== 'string' || !equalSecret(claims.at_hash, expected))
          throw new Error('Invalid at_hash');
      }
      return claims.sub;
    } catch (error) {
      if (error instanceof ApiException && error.getStatus() === 503) throw error;
      throw new ApiException('FTISU_ID_TOKEN_INVALID', 'Could not verify the FTISU identity.', 401);
    }
  }

  async revoke(refreshToken: string): Promise<void> {
    await this.fetchJson((await this.discovery()).revocation_endpoint, {
      method: 'POST',
      headers: this.clientHeaders('application/x-www-form-urlencoded'),
      body: new URLSearchParams({ token: refreshToken }).toString(),
    });
  }

  async directLogin(input: { email: string; password: string }): Promise<ProviderTokens> {
    this.assertDirectAuth();
    const response = await this.authRequest('login', {
      email: input.email,
      password: input.password,
      scope: REQUESTED_SCOPE,
    });
    return this.validateTokens(response as unknown as ProviderTokens);
  }

  async authRequest(
    action:
      | 'login'
      | 'register'
      | 'forgot-password'
      | 'reset-password'
      | 'change-password'
      | 'me'
      | 'verify',
    input: Record<string, unknown>,
    accessToken?: string,
  ): Promise<Record<string, unknown>> {
    this.assertEnabled();
    if (action === 'register' || action === 'login') this.assertDirectAuth();
    const clientAction = ['login', 'register', 'verify'].includes(action);
    const headers: Record<string, string> = accessToken
      ? { 'content-type': 'application/json', authorization: `Bearer ${accessToken}` }
      : clientAction
        ? this.clientHeaders('application/json')
        : { 'content-type': 'application/json' };
    const response = await this.fetchJson<{
      success?: boolean;
      data?: Record<string, unknown>;
      message?: string;
    }>(`${this.options.issuer}/api/v1/auth/${action}`, {
      method: action === 'me' ? 'GET' : 'POST',
      headers,
      ...(action === 'me'
        ? {}
        : {
            body: JSON.stringify({
              ...input,
              ...(clientAction ? { client_id: this.options.clientId } : {}),
            }),
          }),
    });
    if (response.success === false) throw providerUnavailable();
    return response.data ?? { message: response.message ?? 'The request was processed.' };
  }

  private assertDirectAuth(): void {
    this.assertEnabled();
    if (!this.options.directAuth)
      throw new ApiException(
        'FTISU_DIRECT_AUTH_DISABLED',
        'Direct FTISU sign-in and sign-up are not enabled. Use the Continue with FTISU button.',
        403,
      );
  }

  private clientHeaders(contentType: string): Record<string, string> {
    const encoded = (value: string): string => new URLSearchParams({ value }).toString().slice(6);
    const credentials = `${encoded(this.options.clientId)}:${encoded(this.options.clientSecret)}`;
    return {
      'content-type': contentType,
      authorization: `Basic ${Buffer.from(credentials).toString('base64')}`,
    };
  }

  private validateTokens(value: ProviderTokens): ProviderTokens {
    if (
      typeof value.access_token !== 'string' ||
      !value.access_token ||
      typeof value.refresh_token !== 'string' ||
      !value.refresh_token ||
      value.token_type !== 'Bearer' ||
      !Number.isInteger(value.expires_in) ||
      value.expires_in <= 0 ||
      value.expires_in > 86_400 ||
      typeof value.scope !== 'string' ||
      !value.scope.split(' ').includes('openid')
    )
      throw providerUnavailable();
    return value;
  }

  private async signingKey(kid: string): Promise<SigningKey> {
    if (
      !this.keys ||
      this.keys.until <= Date.now() ||
      !this.keys.value.some((key) => key.kid === kid)
    ) {
      const result = await this.fetchJson<{ keys: SigningKey[] }>(
        (await this.discovery()).jwks_uri,
      );
      if (!Array.isArray(result.keys) || result.keys.length > 50) throw providerUnavailable();
      this.keys = { value: result.keys, until: Date.now() + 300_000 };
    }
    const matches = this.keys.value.filter(
      (key) =>
        key.kid === kid &&
        key.kty === 'EC' &&
        key.crv === 'P-256' &&
        (!key.use || key.use === 'sig') &&
        (!key.alg || key.alg === 'ES256') &&
        !key.d,
    );
    if (matches.length !== 1) throw new Error('Unknown signing key');
    return matches[0];
  }

  private async fetchJson<T = Record<string, unknown>>(
    url: string,
    init?: RequestInit,
  ): Promise<T> {
    try {
      const response = await fetch(url, {
        ...init,
        redirect: 'error',
        signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok) {
        let code = '';
        try {
          const error = (await response.json()) as { error?: string | { code?: string } };
          code = typeof error.error === 'string' ? error.error : (error.error?.code ?? '');
        } catch {
          /* Return a stable error, never raw upstream bodies. */
        }
        if (response.status === 429)
          throw new ApiException(
            'FTISU_RATE_LIMITED',
            'FTISU is rate limiting requests. Try again later.',
            429,
            { retryAfter: response.headers.get('retry-after') },
          );
        const known = [
          'INVALID_CREDENTIALS',
          'INVALID_CLIENT',
          'INVALID_TOKEN',
          'INVALID_GRANT',
          'INVALID_SCOPE',
          'UNAUTHORIZED_CLIENT',
          'ACCOUNT_INACTIVE',
          'PASSWORD_CHANGE_REQUIRED',
          'VALIDATION_ERROR',
          'INVALID_REQUEST',
          'CONFLICT',
          'FORBIDDEN',
          'INSUFFICIENT_SCOPE',
        ];
        const normalized = code.toUpperCase();
        if (known.includes(normalized))
          throw new ApiException(
            `FTISU_${normalized}`,
            'FTISU did not accept the request. Check the account details or the application’s permissions.',
            response.status >= 400 && response.status < 500 ? response.status : 503,
          );
        throw providerUnavailable();
      }
      const body = await response.text();
      if (body.length > 1_048_576) throw providerUnavailable();
      return (body ? JSON.parse(body) : {}) as T;
    } catch (error) {
      if (error instanceof ApiException) throw error;
      throw providerUnavailable();
    }
  }
}

function providerUnavailable(): ApiException {
  return new ApiException(
    'FTISU_UNAVAILABLE',
    'Could not reach the FTISU service. Try again later.',
    503,
  );
}
