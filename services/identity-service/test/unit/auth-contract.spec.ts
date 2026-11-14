import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
// eslint-disable-next-line @typescript-eslint/no-require-imports
import request = require('supertest');
import type { Server } from 'node:http';
import type { TokenSet, IdentityUser } from '../../src/modules/auth/dto/ftisu-contract.dto';
import type { AccountOrmEntity } from '../../src/database/entities/account.orm-entity';
import { AuthRepository } from '../../src/modules/auth/auth.repository';
import { AuthService } from '../../src/modules/auth/auth.service';
import { ContractAuthController } from '../../src/modules/auth/contract-auth.controller';
import { ContractAuthService } from '../../src/modules/auth/contract-auth.service';
import { PasswordHasher } from '../../src/modules/auth/password-hasher';
import { TokenService } from '../../src/modules/auth/token.service';
import { academicRoleOf } from '../../src/modules/users/users.service';
import { GlobalExceptionFilter } from '../../src/shared/http/global-exception.filter';
import { LocalBrowserSessionService } from '../../src/modules/auth/local-browser-session.service';
import { createPublicKey } from 'node:crypto';

// Tests the public HTTP contract against the captured authoritative FTISU schema.
const specification = JSON.parse(
  readFileSync(join(__dirname, '../../../../contracts/reference/ftisu-auth.openapi.json'), 'utf8'),
) as {
  components: {
    schemas: { TokenSet: { required: string[] }; User: { properties: Record<string, unknown> } };
  };
  paths: Record<
    string,
    {
      post: {
        requestBody: { content: { 'application/json': { schema: { required: string[] } } } };
        responses: Record<
          string,
          { content: { 'application/json': { schema: { $ref: string } } } }
        >;
      };
    }
  >;
};
const bodyOf = (
  response: request.Response,
): {
  data: TokenSet & { user: IdentityUser };
  error: { code: string; fields?: Record<string, string[]> };
} =>
  response.body as {
    data: TokenSet & { user: IdentityUser };
    error: { code: string; fields?: Record<string, string[]> };
  };
const account: AccountOrmEntity = {
  id: '68bd8cb5-ab3e-4a47-88ac-4879f16af23f',
  email: 'student@example.com',
  studentCode: '22520001',
  identityFullName: 'Student Name',
  identityRoles: ['Student'],
  passwordHash: 'not-returned',
  authProvider: 'local',
  ftisuIssuer: null,
  ftisuSubject: null,
  ftisuRoles: [],
  firstName: 'Student',
  lastName: 'Name',
  role: 'user',
  status: 'active',
  bannedAt: null,
  bannedUntil: null,
  banReason: null,
  lastLoginAt: null,
  createdAt: new Date(),
  updatedAt: new Date(),
};

describe('FTISU-compatible local authentication HTTP contract', () => {
  let app: INestApplication;
  let tokens: TokenService;
  const auth = {
    login: jest.fn(),
    register: jest.fn(),
    refresh: jest.fn(),
    authenticateAccessToken: jest.fn(),
    forgotPassword: jest.fn(),
    resetPassword: jest.fn(),
  };
  const accounts = {
    findAccountById: jest.fn(),
    revokeByRefreshToken: jest.fn(),
    revokeBySession: jest.fn(),
  };

  beforeAll(async () => {
    const config = new ConfigService({
      auth: { provider: 'local', clientId: 'aio-test' },
      jwt: {
        accessSecret: 'test-signing-secret-more-than-thirty-two-characters',
        issuer: 'aio-test',
        audience: 'aio-test',
        accessTtlSeconds: 900,
      },
    });
    tokens = new TokenService(new JwtService(), config);
    const module = await Test.createTestingModule({
      controllers: [ContractAuthController],
      providers: [
        ContractAuthService,
        PasswordHasher,
        { provide: ConfigService, useValue: config },
        { provide: AuthService, useValue: auth },
        { provide: AuthRepository, useValue: accounts },
        { provide: TokenService, useValue: tokens },
        { provide: LocalBrowserSessionService, useValue: {} },
      ],
    }).compile();
    app = module.createNestApplication();
    app.setGlobalPrefix('api');
    app.useGlobalPipes(
      new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }),
    );
    app.useGlobalFilters(new GlobalExceptionFilter());
    await app.init();
  });
  afterAll(() => app.close());
  beforeEach(() => {
    jest.clearAllMocks();
    accounts.findAccountById.mockResolvedValue(account);
    auth.authenticateAccessToken.mockResolvedValue(account);
    auth.login.mockImplementation(
      async (_email: string, _password: string, _context: unknown, scope?: string) => ({
        userId: account.id,
        accessToken: await tokens.issueAccessToken(account, 'test-session', scope),
        refreshToken: 'refresh-token-first',
        success: true,
        message: 'Signed in',
      }),
    );
    auth.forgotPassword.mockResolvedValue({
      success: true,
      message: 'Same public message',
      resetUrl: 'must-not-leak',
    });
  });

  const credentials = { client_id: 'aio-test', email: account.email, password: 'example-password' };
  it('returns the documented snake_case TokenSet and User, without legacy fields', async () => {
    const response = await request(app.getHttpServer() as Server)
      .post('/api/v1/auth/login')
      .send(credentials)
      .expect(200);
    expect(Object.keys(response.body as object).sort()).toEqual(['data', 'success']);
    const data = bodyOf(response).data;
    expect(response.headers['cache-control']).toBe('no-store');
    const jwk = tokens.publicKeys().keys[0];
    expect(jwk).not.toHaveProperty('d');
    const key = createPublicKey({ key: jwk, format: 'jwk' }).export({
      type: 'spki',
      format: 'pem',
    });
    await expect(
      new JwtService().verifyAsync(data.access_token, {
        publicKey: key,
        algorithms: ['ES256'],
        issuer: 'aio-test',
        audience: 'aio-test',
      }),
    ).resolves.toMatchObject({ sub: account.id, roles: ['Student'] });
    for (const field of specification.components.schemas.TokenSet.required)
      expect(data).toHaveProperty(field);
    expect(data).toMatchObject({
      token_type: 'Bearer',
      expires_in: 900,
      scope: 'openid profile email',
      user: {
        id: account.id,
        email: account.email,
        full_name: 'Student Name',
        roles: ['Student'],
      },
    });
    expect(data).not.toHaveProperty('accessToken');
    expect(data).not.toHaveProperty('refreshToken');
    expect(data).not.toHaveProperty('userId');
    expect(
      Object.keys(data.user).every(
        (key) => key in specification.components.schemas.User.properties,
      ),
    ).toBe(true);
  });

  it.each(
    specification.paths['/api/v1/auth/login'].post.requestBody.content['application/json'].schema
      .required,
  )('requires the documented login field %s', async (field) => {
    const input: Record<string, string> = { ...credentials };
    delete input[field];
    const result = await request(app.getHttpServer() as Server)
      .post('/api/v1/auth/login')
      .send(input)
      .expect(400);
    expect(result.body).toMatchObject({ success: false, error: { code: 'VALIDATION_ERROR' } });
    expect(auth.login).not.toHaveBeenCalled();
  });

  it('rejects a client that is not registered', async () => {
    const result = await request(app.getHttpServer() as Server)
      .post('/api/v1/auth/login')
      .send({ ...credentials, client_id: 'different-app' })
      .expect(401);
    expect(bodyOf(result).error.code).toBe('INVALID_CLIENT');
    expect(auth.login).not.toHaveBeenCalled();
  });

  it('does not silently ignore caller-supplied roles', async () => {
    await request(app.getHttpServer() as Server)
      .post('/api/v1/auth/login')
      .send({ ...credentials, roles: ['Admin'] })
      .expect(400);
    expect(auth.login).not.toHaveBeenCalled();
  });

  it('does not expose email when the granted scope excludes email', async () => {
    const response = await request(app.getHttpServer() as Server)
      .post('/api/v1/auth/login')
      .send({ ...credentials, scope: 'openid profile' })
      .expect(200);
    expect(bodyOf(response).data.scope).toBe('openid profile');
    expect(bodyOf(response).data.user).not.toHaveProperty('email');
  });

  it('returns Message directly as the published forgot-password schema specifies', async () => {
    expect(
      specification.paths['/api/v1/auth/forgot-password'].post.responses['200'].content[
        'application/json'
      ].schema.$ref,
    ).toBe('#/components/schemas/Message');
    const response = await request(app.getHttpServer() as Server)
      .post('/api/v1/auth/forgot-password')
      .send({ email: account.email })
      .expect(200);
    expect(response.body).toEqual({ message: 'Same public message' });
  });

  it('accepts student registration fields and rejects password mismatch before account creation', async () => {
    const registration = {
      client_id: 'aio-test',
      student_code: '22520001',
      email_kind: 'PERSONAL',
      personal_email: account.email,
      full_name: 'Student Name',
      password: 'example-password',
      confirm_password: 'different-password',
    };
    const response = await request(app.getHttpServer() as Server)
      .post('/api/v1/auth/register')
      .send(registration)
      .expect(400);
    expect(bodyOf(response).error.code).toBe('VALIDATION_ERROR');
    expect(bodyOf(response).error.fields?.confirm_password).toEqual([
      'Mật khẩu xác nhận không khớp.',
    ]);
    expect(auth.register).not.toHaveBeenCalled();
    await request(app.getHttpServer() as Server)
      .post('/api/v1/auth/register')
      .send({ ...registration, confirm_password: registration.password })
      .expect(200);
    expect(auth.register).toHaveBeenCalledWith(
      expect.objectContaining({
        studentCode: '22520001',
        email: account.email,
        fullName: 'Student Name',
      }),
    );
  });

  it('requires a confidential client for token verification', async () => {
    const response = await request(app.getHttpServer() as Server)
      .post('/api/v1/auth/verify')
      .send({ token: 'some-token' })
      .expect(403);
    expect(bodyOf(response).error.code).toBe('UNAUTHORIZED_CLIENT');
  });

  it('keeps opaque FTISU identity subjects and does not turn Staff into Student', () => {
    const staff = {
      ...account,
      authProvider: 'ftisu' as const,
      ftisuSubject: 'staff:opaque-subject',
      ftisuRoles: ['Staff'],
    };
    expect(academicRoleOf(staff)).toBeUndefined();
  });
});
