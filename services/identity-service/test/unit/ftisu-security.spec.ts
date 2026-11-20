import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { generateKeyPairSync } from 'node:crypto';
import { ftisuConfiguration } from '../../src/modules/ftisu/ftisu.config';
import {
  challenge,
  readCookie,
  safeNext,
  seal,
  unseal,
} from '../../src/modules/ftisu/ftisu.crypto';
import { FtisuProvider } from '../../src/modules/ftisu/ftisu.provider';

const key = 'ab'.repeat(32);
const environment = {
  NODE_ENV: 'test',
  FTISU_ENABLED: 'true',
  FTISU_CLIENT_ID: 'test-client',
  FTISU_CLIENT_SECRET: 'test-secret',
  INTERNAL_API_TOKEN: 'test-internal',
  FTISU_TOKEN_ENCRYPTION_KEY: key,
  FRONTEND_URL: 'http://localhost:5173',
};

describe('FTISU boundary security', () => {
  it('can boot without registration and refuses incomplete enabled configuration', () => {
    expect(ftisuConfiguration({}).enabled).toBe(false);
    expect(() => ftisuConfiguration({ FTISU_ENABLED: 'true' })).toThrow();
    expect(() =>
      ftisuConfiguration({ ...environment, FTISU_TOKEN_ENCRYPTION_KEY: 'weak' }),
    ).toThrow();
    expect(() => ftisuConfiguration({ ...environment, NODE_ENV: 'production' })).toThrow();
    expect(() =>
      ftisuConfiguration({ ...environment, FTISU_REDIRECT_URI: 'https://evil.example/callback' }),
    ).toThrow();
  });

  it('does not call direct-login APIs without explicit permission', async () => {
    const provider = new FtisuProvider(
      new ConfigService({ ftisu: ftisuConfiguration(environment) }),
      new JwtService({}),
    );
    await expect(
      provider.directLogin({ email: 'test@example.com', password: 'not-sent' }),
    ).rejects.toHaveProperty('code', 'FTISU_DIRECT_AUTH_DISABLED');
  });

  it('encrypts secrets and rejects a modified ciphertext', () => {
    const encrypted = seal({ refresh: 'private-refresh-token' }, key);
    expect(encrypted).not.toContain('private-refresh-token');
    expect(unseal(encrypted, key)).toEqual({ refresh: 'private-refresh-token' });
    const changed = `${encrypted[0] === 'Z' ? 'Y' : 'Z'}${encrypted.slice(1)}`;
    expect(() => unseal(changed, key)).toThrow();
    expect(() => unseal(encrypted, 'cd'.repeat(32))).toThrow();
  });

  it('uses the standard PKCE S256 test vector', () => {
    expect(challenge('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk')).toBe(
      'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
    );
  });

  it.each([
    '//evil.example',
    '/\\evil.example',
    'https://evil.example',
    '/%5cevil',
    '/api/auth/login',
    '/auth/ftisu/complete',
    '/\nunsafe',
  ])('rejects unsafe post-login destinations: %s', (value) => {
    expect(safeNext(value, 'http://localhost:5173')).toBe('/dashboard');
  });

  it('preserves a project destination and rejects duplicate cookies', () => {
    expect(safeNext('/editor/project?file=main.tex', 'http://localhost:5173')).toBe(
      '/editor/project?file=main.tex',
    );
    expect(readCookie('ftisu_session=a; ftisu_session=b', 'ftisu_session')).toBe('');
  });
});

describe('FTISU ID token verification', () => {
  const jwt = new JwtService({});
  const pair = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const pem = pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  const publicKey = {
    ...pair.publicKey.export({ format: 'jwk' }),
    kid: 'signing-1',
    use: 'sig',
    alg: 'ES256',
  };
  let provider: FtisuProvider;

  beforeEach(() => {
    provider = new FtisuProvider(
      new ConfigService({ ftisu: ftisuConfiguration(environment) }),
      jwt,
    );
    jest.spyOn(globalThis, 'fetch').mockImplementation((url): Promise<Response> =>
      Promise.resolve(
        new Response(
          JSON.stringify(
            (typeof url === 'string' ? url : url instanceof URL ? url.href : url.url).endsWith(
              'openid-configuration',
            )
              ? {
                  issuer: 'https://lms.ftisu.vn',
                  authorization_endpoint: 'https://lms.ftisu.vn/api/v1/oauth/authorize',
                  token_endpoint: 'https://lms.ftisu.vn/api/v1/oauth/token',
                  userinfo_endpoint: 'https://lms.ftisu.vn/api/v1/oauth/userinfo',
                  revocation_endpoint: 'https://lms.ftisu.vn/api/v1/oauth/revoke',
                  jwks_uri: 'https://lms.ftisu.vn/api/v1/oauth/jwks',
                }
              : { keys: [publicKey] },
          ),
          { status: 200 },
        ),
      ),
    );
  });
  afterEach(() => jest.restoreAllMocks());

  const signed = (claims: Record<string, unknown> = {}): Promise<string> =>
    jwt.signAsync(
      { nonce: 'browser-nonce', ...claims },
      {
        privateKey: pem,
        algorithm: 'ES256',
        keyid: 'signing-1',
        issuer: 'https://lms.ftisu.vn',
        audience: 'test-client',
        subject: 'stable-subject',
        expiresIn: 60,
      },
    );

  it('accepts the expected issuer, audience, nonce and ES256 key', async () => {
    await expect(provider.verifyIdToken(await signed(), 'browser-nonce', 'access')).resolves.toBe(
      'stable-subject',
    );
  });
  it('rejects a wrong nonce or audience', async () => {
    await expect(
      provider.verifyIdToken(await signed(), 'wrong-nonce', 'access'),
    ).rejects.toHaveProperty('code', 'FTISU_ID_TOKEN_INVALID');
    const badAudience = await jwt.signAsync(
      { nonce: 'browser-nonce' },
      {
        privateKey: pem,
        algorithm: 'ES256',
        keyid: 'signing-1',
        issuer: 'https://lms.ftisu.vn',
        audience: 'another-app',
        subject: 'stable-subject',
        expiresIn: 60,
      },
    );
    await expect(
      provider.verifyIdToken(badAudience, 'browser-nonce', 'access'),
    ).rejects.toHaveProperty('code', 'FTISU_ID_TOKEN_INVALID');
  });
  it('rejects algorithm confusion and an invalid access-token hash', async () => {
    const hmac = await jwt.signAsync(
      { nonce: 'browser-nonce' },
      { secret: 'not-a-public-key', algorithm: 'HS256' },
    );
    await expect(provider.verifyIdToken(hmac, 'browser-nonce', 'access')).rejects.toHaveProperty(
      'code',
      'FTISU_ID_TOKEN_INVALID',
    );
    await expect(
      provider.verifyIdToken(await signed({ at_hash: 'wrong' }), 'browser-nonce', 'access'),
    ).rejects.toHaveProperty('code', 'FTISU_ID_TOKEN_INVALID');
  });
});

describe('FTISU token refresh', () => {
  const issuer = 'https://lms.ftisu.vn';
  const discovery = {
    issuer,
    authorization_endpoint: `${issuer}/authorize`,
    token_endpoint: `${issuer}/token`,
    userinfo_endpoint: `${issuer}/userinfo`,
    revocation_endpoint: `${issuer}/revoke`,
    jwks_uri: `${issuer}/jwks`,
  };
  let fetchMock: jest.SpyInstance | undefined;
  afterEach(() => fetchMock?.mockRestore());

  async function refreshWith(tokenResponse: Record<string, unknown>): Promise<unknown> {
    fetchMock = jest
      .spyOn(global, 'fetch')
      .mockImplementation((input) =>
        Promise.resolve(
          new Response(
            JSON.stringify(
              (input as string).endsWith('/.well-known/openid-configuration')
                ? discovery
                : tokenResponse,
            ),
          ),
        ),
      );
    const provider = new FtisuProvider(
      new ConfigService({ ftisu: ftisuConfiguration(environment) }),
      new JwtService({}),
    );
    return provider.refresh('current-refresh-token');
  }

  it('rejects omitted rotation fields required by FTISU, never reusing the consumed token', async () => {
    await expect(
      refreshWith({ access_token: 'new-access', token_type: 'Bearer', expires_in: 900 }),
    ).rejects.toHaveProperty('code', 'FTISU_UNAVAILABLE');
  });

  it('rejects the same refresh token returned again', async () => {
    await expect(
      refreshWith({
        access_token: 'new-access',
        refresh_token: 'current-refresh-token',
        token_type: 'Bearer',
        expires_in: 900,
        scope: 'openid profile email',
      }),
    ).rejects.toHaveProperty('code', 'FTISU_UNAVAILABLE');
  });

  it('rejects a non-integer lifetime', async () => {
    await expect(
      refreshWith({
        access_token: 'new-access',
        refresh_token: 'rotated',
        token_type: 'Bearer',
        expires_in: 900.5,
        scope: 'openid profile email',
      }),
    ).rejects.toHaveProperty('code', 'FTISU_UNAVAILABLE');
  });

  it('stores a rotated refresh token', async () => {
    await expect(
      refreshWith({
        access_token: 'new-access',
        refresh_token: 'rotated',
        token_type: 'Bearer',
        expires_in: 900,
        scope: 'openid profile email',
      }),
    ).resolves.toHaveProperty('refresh_token', 'rotated');
  });

  it('still rejects a refresh response without an access token', async () => {
    await expect(
      refreshWith({ refresh_token: 'rotated', token_type: 'Bearer', expires_in: 900 }),
    ).rejects.toHaveProperty('code', 'FTISU_UNAVAILABLE');
  });
});
