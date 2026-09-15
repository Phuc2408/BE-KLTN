import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { JwtService } from '@nestjs/jwt';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
// eslint-disable-next-line @typescript-eslint/no-require-imports
import request = require('supertest');
import { AppModule } from '../src/app.module';
import { configureGateway } from '../src/gateway';

const SECRET = 'a-test-secret-that-is-longer-than-thirty-two-characters';
const codeOf = (res: { body: unknown }): unknown => (res.body as { code?: string }).code;

describe('API gateway', () => {
  let app: NestExpressApplication;
  let upstream: Server;
  let received: { url?: string; body: string; authorization?: string }[];
  const jwt = new JwtService({ secret: SECRET });
  const token = (role: string, expiresIn = 900, subject = 'user-id'): Promise<string> =>
    jwt.signAsync(
      { typ: 'access', role },
      { subject, issuer: 'kltn-identity-service', audience: 'kltn-api', expiresIn },
    );
  // Accounts named here are banned; "redis-down" simulates an unreachable ban list.
  const isBanned = (accountId: string): Promise<boolean> =>
    accountId === 'redis-down'
      ? Promise.reject(new Error('connection refused'))
      : Promise.resolve(accountId === 'banned-id');
  const http = (): ReturnType<typeof request> => request(app.getHttpServer());

  beforeAll(async () => {
    upstream = createServer((req, res) => {
      let body = '';
      req.on('data', (chunk: Buffer) => (body += chunk.toString()));
      req.on('end', () => {
        received.push({ url: req.url, body, authorization: req.headers.authorization });
        res.writeHead(200, { 'access-control-allow-origin': 'http://evil.example' });
        res.end('{}');
      });
    });
    await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));

    Object.assign(process.env, {
      IDENTITY_SERVICE_URL: `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`,
      AI_RESEARCH_SERVICE_URL: 'http://127.0.0.1:1', // refuses connections
      JWT_ACCESS_SECRET: SECRET,
      JWT_ISSUER: 'kltn-identity-service',
      JWT_AUDIENCE: 'kltn-api',
      CORS_ORIGINS: 'http://localhost:5173',
    });
    app = await NestFactory.create<NestExpressApplication>(AppModule, {
      bodyParser: false,
      logger: false,
    });
    configureGateway(app, isBanned);
    await app.init();
  });

  afterAll(async () => {
    await app.close();
    upstream.close();
  });

  beforeEach(() => (received = []));

  it('proxies a public route with its path and body, under the gateway CORS policy', async () => {
    const res = await http()
      .post('/api/auth/login?x=1')
      .set('origin', 'http://localhost:5173')
      .send('{"email":"a@b.c"}');

    expect(res.status).toBe(200);
    expect(res.headers['access-control-allow-origin']).toBe('http://localhost:5173');
    expect(received).toEqual([
      { url: '/api/auth/login?x=1', body: '{"email":"a@b.c"}', authorization: undefined },
    ]);
  });

  it('requires a valid token on protected routes and forwards it', async () => {
    expect(codeOf(await http().get('/api/users/profile'))).toBe('AUTH_ACCESS_TOKEN_INVALID');
    expect(received).toHaveLength(0);

    const bearer = `Bearer ${await token('user')}`;
    expect((await http().get('/api/users/profile').set('authorization', bearer)).status).toBe(200);
    expect(received[0].authorization).toBe(bearer);
  });

  it('refuses a still-valid token of a banned account without forwarding it', async () => {
    const res = await http()
      .get('/api/users/profile')
      .set('authorization', `Bearer ${await token('user', 900, 'banned-id')}`);

    expect([res.status, codeOf(res)]).toEqual([423, 'ACCOUNT_BANNED']);
    expect(received).toHaveLength(0);
  });

  it('fails closed when the ban list cannot be read', async () => {
    const res = await http()
      .get('/api/users/profile')
      .set('authorization', `Bearer ${await token('user', 900, 'redis-down')}`);

    expect([res.status, codeOf(res)]).toEqual([503, 'DEPENDENCY_UNAVAILABLE']);
    expect(received).toHaveLength(0);
  });

  it('refuses a token without a subject', async () => {
    const unsigned = await jwt.signAsync(
      { typ: 'access', role: 'user' },
      { issuer: 'kltn-identity-service', audience: 'kltn-api', expiresIn: 900 },
    );
    const res = await http().get('/api/users/profile').set('authorization', `Bearer ${unsigned}`);

    expect(codeOf(res)).toBe('AUTH_ACCESS_TOKEN_INVALID');
  });

  it('ignores an expired token on the public refresh route', async () => {
    const res = await http()
      .post('/api/auth/refresh')
      .set('authorization', `Bearer ${await token('user', -60)}`);

    expect(res.status).toBe(200);
  });

  it('refuses a non-admin on admin routes', async () => {
    const res = await http()
      .get('/api/admin/stats')
      .set('authorization', `Bearer ${await token('user')}`);

    expect([res.status, codeOf(res)]).toEqual([403, 'ADMIN_REQUIRED']);
  });

  it.each([
    ['an unknown path', '/api/nope', 404, 'ROUTE_NOT_FOUND'],
    ['a service not deployed', '/api/projects', 503, 'DEPENDENCY_UNAVAILABLE'],
    ['a service that is down', '/api/ai/detect', 503, 'DEPENDENCY_UNAVAILABLE'],
  ])('answers %s with the contract error', async (_case, path, status, code) => {
    const res = await http()
      .get(path)
      .set('authorization', `Bearer ${await token('user')}`);

    expect([res.status, codeOf(res)]).toEqual([status, code]);
  });

  it('rate limits credential routes per address', async () => {
    let res = await http().post('/api/auth/register');
    while (res.status !== 429 && received.length < 20)
      res = await http().post('/api/auth/register');

    expect(codeOf(res)).toBe('RATE_LIMITED');
    expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
  });
});
