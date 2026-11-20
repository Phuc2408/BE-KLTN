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
  let received: { url?: string; body: string; authorization?: string; cookie?: string }[];
  const jwt = new JwtService({ secret: SECRET });
  const token = (role: string, expiresIn = 900): Promise<string> =>
    jwt.signAsync(
      { typ: 'access', role, sub: 'test-user' },
      { issuer: 'kltn-identity-service', audience: 'kltn-api', expiresIn },
    );
  const http = (): ReturnType<typeof request> => request(app.getHttpServer());

  beforeAll(async () => {
    const resolvedToken = await token('user');
    upstream = createServer((req, res) => {
      if (req.url === '/api/ai/unavailable') {
        req.socket.destroy();
        return;
      }
      let body = '';
      req.on('data', (chunk: Buffer) => (body += chunk.toString()));
      req.on('end', () => {
        if (req.url === '/internal/auth/resolve') {
          try {
            const { accessToken } = JSON.parse(body) as { accessToken: string };
            const claims = jwt.verify<{ sub: string }>(accessToken, {
              algorithms: ['HS256'],
              issuer: 'kltn-identity-service',
              audience: 'kltn-api',
            });
            if (!claims.sub) throw new Error('Missing subject');
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ accessToken }));
          } catch {
            res.writeHead(401, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ code: 'AUTH_ACCESS_TOKEN_INVALID' }));
          }
          return;
        }
        received.push({
          url: req.url,
          body,
          authorization: req.headers.authorization,
          cookie: req.headers.cookie,
        });
        if (
          req.url === '/internal/auth/ftisu/resolve' ||
          req.url === '/internal/auth/local/resolve'
        ) {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ accessToken: resolvedToken }));
          return;
        }
        res.writeHead(200, { 'access-control-allow-origin': 'http://evil.example' });
        res.end('{}');
      });
    });
    await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));

    Object.assign(process.env, {
      IDENTITY_SERVICE_URL: `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`,
      AI_RESEARCH_SERVICE_URL: 'http://127.0.0.1:1', // refuses connections
      AI_SERVICE_URL: `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`,
      // Stands in for compile-service while PROJECT_SERVICE_URL stays unset.
      COMPILE_SERVICE_URL: `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`,
      JWT_ACCESS_SECRET: SECRET,
      JWT_ISSUER: 'kltn-identity-service',
      JWT_AUDIENCE: 'kltn-api',
      CORS_ORIGINS: 'http://localhost:5173',
    });
    app = await NestFactory.create<NestExpressApplication>(AppModule, {
      bodyParser: false,
      logger: false,
    });
    configureGateway(app);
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

  it('ignores an expired token on the public refresh route', async () => {
    const res = await http()
      .post('/api/auth/refresh')
      .set('authorization', `Bearer ${await token('user', -60)}`);

    expect(res.status).toBe(200);
  });

  it.each([
    '/api/users/profile',
    '/api/projects/p1/compilations/j1',
    '/api/ai/detect',
    '/api/auth/login',
  ])(
    'removes FTISU cookies before proxying %s, including bearer-authenticated requests',
    async (path) => {
      const bearer = `Bearer ${await token('user')}`;
      const res = await http()
        .get(path)
        .set('authorization', bearer)
        .set('cookie', `ftisu_session=${'x'.repeat(43)}; ftisu_oauth=transaction; theme=dark`);
      expect(res.status).toBe(200);
      expect(received[0].cookie).toBe('theme=dark');
      expect(received[0].authorization).toBe(bearer);
    },
  );

  it('resolves cookie authentication and forwards only the internal bearer', async () => {
    const session = 'x'.repeat(43);
    const res = await http().get('/api/ai/detect').set('cookie', `ftisu_session=${session}`);
    expect(res.status).toBe(200);
    expect(received).toHaveLength(2);
    expect(received[0].url).toBe('/internal/auth/ftisu/resolve');
    expect(JSON.parse(received[0].body)).toEqual({ sessionToken: session });
    expect(received.every((request) => request.cookie === undefined)).toBe(true);
    expect(received[1].authorization).toMatch(/^Bearer /);
  });

  it('resolves the local HttpOnly cookie and strips it from downstream requests', async () => {
    const session = 'l'.repeat(43);
    const response = await http()
      .get('/api/ai/detect')
      .set('cookie', `aio_session=${session}; theme=dark`);
    expect(response.status).toBe(200);
    expect(received[0].url).toBe('/internal/auth/local/resolve');
    expect(JSON.parse(received[0].body)).toEqual({ sessionToken: session });
    expect(received[1].cookie).toBe('theme=dark');
  });

  it('rejects expired bearer tokens before they reach downstream services', async () => {
    expect(
      (
        await http()
          .get('/api/users/profile')
          .set('authorization', `Bearer ${await token('user', -60)}`)
      ).status,
    ).toBe(401);
    expect(received).toHaveLength(0);
  });

  it.each(['/api/auth/ftisu/session', '/api/auth/ftisu/callback'])(
    'preserves cookies for the FTISU identity endpoint %s',
    async (path) => {
      const cookie = `ftisu_session=${'x'.repeat(43)}; ftisu_oauth=transaction`;
      expect((await http().get(path).set('cookie', cookie)).status).toBe(200);
      expect(received[0].cookie).toBe(cookie);
    },
  );

  it('refuses a non-admin on admin routes', async () => {
    const res = await http()
      .get('/api/admin/stats')
      .set('authorization', `Bearer ${await token('user')}`);

    expect([res.status, codeOf(res)]).toEqual([403, 'ADMIN_REQUIRED']);
  });

  it.each([
    ['an unknown path', '/api/nope', 404, 'ROUTE_NOT_FOUND'],
    ['a service not deployed', '/api/projects', 503, 'DEPENDENCY_UNAVAILABLE'],
    // Conferences live in project-service, which these tests do not deploy.
    ['conferences without project-service', '/api/conferences', 503, 'DEPENDENCY_UNAVAILABLE'],
    ['papers without project-service', '/api/papers/links', 503, 'DEPENDENCY_UNAVAILABLE'],
    ['notifications without project-service', '/api/notifications', 503, 'DEPENDENCY_UNAVAILABLE'],
    ['a service that is down', '/api/ai/unavailable', 503, 'DEPENDENCY_UNAVAILABLE'],
    // REVISION_URL is unset: this must not fall through to AI_SERVICE_URL.
    ['revision without its service', '/api/ai/revisions', 503, 'DEPENDENCY_UNAVAILABLE'],
  ])('answers %s with the contract error', async (_case, path, status, code) => {
    const res = await http()
      .get(path)
      .set('authorization', `Bearer ${await token('user')}`);

    expect([res.status, codeOf(res)]).toEqual([status, code]);
  });

  it('sends compilations to compile-service ahead of the project route', async () => {
    const bearer = `Bearer ${await token('user')}`;
    const compiled = await http()
      .get('/api/projects/p1/compilations/j1/pdf')
      .set('authorization', bearer);
    expect(compiled.status).toBe(200);
    expect(received[0].url).toBe('/api/projects/p1/compilations/j1/pdf');

    const project = await http().get('/api/projects/p1/compilationsX').set('authorization', bearer);
    expect([project.status, codeOf(project)]).toEqual([503, 'DEPENDENCY_UNAVAILABLE']);
  });

  it('protects AI requests and forwards them to AI_SERVICE_URL with the full body', async () => {
    expect((await http().post('/api/ai/detect').send({ text: 'private text' })).status).toBe(401);
    expect(received).toHaveLength(0);

    const bearer = `Bearer ${await token('user')}`;
    const payload = { text: 'Research text', projectId: 'p1', nodeId: 'n1' };
    const response = await http().post('/api/ai/detect').set('authorization', bearer).send(payload);
    expect(response.status).toBe(200);
    expect(received[0]).toEqual({
      url: '/api/ai/detect',
      body: JSON.stringify(payload),
      authorization: bearer,
    });
  });

  it('streams AI file uploads and routes reserved research capabilities to the same service', async () => {
    const bearer = `Bearer ${await token('user')}`;
    const upload = await http()
      .post('/api/ai/detect-file')
      .set('authorization', bearer)
      .attach('file', Buffer.from('paper text'), 'paper.txt');
    expect(upload.status).toBe(200);
    expect(received[0].url).toBe('/api/ai/detect-file');
    expect(received[0].body).toContain('paper text');

    const research = await http()
      .post('/api/research/review')
      .set('authorization', bearer)
      .send({ text: 'paper' });
    expect(research.status).toBe(200);
    expect(received[1].url).toBe('/api/research/review');
  });

  it('rate limits credential routes per address', async () => {
    let res = await http().post('/api/auth/register');
    while (res.status !== 429 && received.length < 20)
      res = await http().post('/api/auth/register');

    expect(codeOf(res)).toBe('RATE_LIMITED');
    expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
  });
});
