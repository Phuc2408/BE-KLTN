import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { NestFactory } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import type { NestExpressApplication } from '@nestjs/platform-express';
// eslint-disable-next-line @typescript-eslint/no-require-imports
import request = require('supertest');
import { AppModule } from '../src/app.module';
import { configureGateway } from '../src/gateway';

const SECRET = 'a-test-secret-that-is-longer-than-thirty-two-characters';
const SERVICE_JOB_ID = 'a'.repeat(32);
const EVENTS =
  'id: 1\nevent: result\ndata: {"index":0,"status":"proposed"}\n\nevent: done\ndata: {"status":"done"}\n\n';

interface Received {
  method?: string;
  url?: string;
  body: string;
  authorization?: string;
  lastEventId?: string | string[];
}

interface Canned {
  status: number;
  body: unknown;
  headers?: Record<string, string>;
}

describe('Academic revision routes', () => {
  let app: NestExpressApplication;
  let service: Server;
  let received: Received[];
  let canned: Canned | null;
  let onEvents: ((res: ServerResponse) => void) | null;
  let dropConnections: boolean;

  const jwt = new JwtService({ secret: SECRET });
  const bearer = async (sub: string): Promise<string> =>
    `Bearer ${await jwt.signAsync(
      { typ: 'access', role: 'user', sub },
      { issuer: 'kltn-identity-service', audience: 'kltn-api', expiresIn: 900 },
    )}`;
  const http = (): ReturnType<typeof request> => request(app.getHttpServer());
  const codeOf = (res: { body: unknown }): unknown => (res.body as { code?: string }).code;

  /** Tạo job bằng tài khoản `owner` và trả về job id đã ký. */
  const createJob = async (owner = 'owner'): Promise<string> => {
    const res = await http()
      .post('/api/ai/revisions')
      .set('authorization', await bearer(owner))
      .send({ text: 'A sentence.' });
    expect(res.status).toBe(202);
    received = [];
    return (res.body as { data: { id: string } }).data.id;
  };

  beforeAll(async () => {
    service = createServer((req, res) => {
      if (req.url === '/internal/auth/resolve') {
        let raw = '';
        req.on('data', (chunk: Buffer) => {
          raw += chunk.toString();
        });
        req.on('end', () => {
          try {
            const { accessToken } = JSON.parse(raw) as { accessToken: string };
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
        });
        return;
      }
      if (dropConnections) {
        req.socket.destroy();
        return;
      }
      let body = '';
      req.on('data', (chunk: Buffer) => (body += chunk.toString()));
      req.on('end', () => {
        received.push({
          method: req.method,
          url: req.url,
          body,
          authorization: req.headers.authorization,
          lastEventId: req.headers['last-event-id'],
        });
        if (canned) {
          res.writeHead(canned.status, { 'content-type': 'application/json', ...canned.headers });
          res.end(JSON.stringify(canned.body));
        } else if (req.url?.endsWith('/events')) {
          if (onEvents) {
            onEvents(res);
          } else {
            res.writeHead(200, { 'content-type': 'text/event-stream' });
            res.end(EVENTS);
          }
        } else if (req.method === 'POST' && req.url === '/v1/revisions') {
          res.writeHead(202, { 'content-type': 'application/json' });
          res.end(
            JSON.stringify({ id: SERVICE_JOB_ID, status: 'queued', total: 1, sentences: [] }),
          );
        } else if (req.url === '/v1/regenerate') {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(
            JSON.stringify({ text: 'A sentence.', status: 'proposed', proposal: 'One sentence.' }),
          );
        } else if (req.url === '/v1/feedback') {
          res.writeHead(202, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ stored: true, text_stored: false }));
        } else {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ id: SERVICE_JOB_ID, status: 'running', results: [] }));
        }
      });
    });
    await new Promise<void>((resolve) => service.listen(0, '127.0.0.1', resolve));

    Object.assign(process.env, {
      IDENTITY_SERVICE_URL: `http://127.0.0.1:${(service.address() as AddressInfo).port}`,
      REVISION_URL: `http://127.0.0.1:${(service.address() as AddressInfo).port}/`,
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
    await app.listen(0, '127.0.0.1');
  });

  afterAll(async () => {
    await app.close();
    service.closeAllConnections();
    service.close();
  });

  beforeEach(() => {
    received = [];
    canned = null;
    onEvents = null;
    dropConnections = false;
  });

  it.each([
    ['post', '/api/ai/revisions'],
    ['post', '/api/ai/revisions/feedback'],
    ['post', '/api/ai/revisions/regenerate'],
    ['get', `/api/ai/revisions/${SERVICE_JOB_ID}`],
    ['get', `/api/ai/revisions/${SERVICE_JOB_ID}/events`],
    ['delete', `/api/ai/revisions/${SERVICE_JOB_ID}`],
  ] as const)('requires a token on %s %s', async (method, path) => {
    const res = await http()[method](path);

    expect([res.status, codeOf(res)]).toEqual([401, 'AUTH_ACCESS_TOKEN_INVALID']);
    expect(received).toHaveLength(0);
  });

  it('refuses a token without a subject, because the job could not be tied to anyone', async () => {
    const token = await jwt.signAsync(
      { typ: 'access', role: 'user' },
      { issuer: 'kltn-identity-service', audience: 'kltn-api', expiresIn: 900 },
    );
    const res = await http()
      .post('/api/ai/revisions')
      .set('authorization', `Bearer ${token}`)
      .send({ text: 'A sentence.' });

    expect([res.status, codeOf(res)]).toEqual([401, 'AUTH_ACCESS_TOKEN_INVALID']);
    expect(received).toHaveLength(0);
  });

  it('creates a job under the contract envelope without forwarding the user token', async () => {
    const res = await http()
      .post('/api/ai/revisions')
      .set('authorization', await bearer('owner'))
      .send({ text: 'A sentence.' });

    const body = res.body as {
      success: boolean;
      data: { id: string; status: string; total: number };
    };
    expect(res.status).toBe(202);
    expect(body.success).toBe(true);
    expect(body.data).toMatchObject({ status: 'queued', total: 1 });
    expect(body.data.id).toMatch(new RegExp(`^${SERVICE_JOB_ID}\\.[A-Za-z0-9_-]+$`));
    expect(received).toEqual([
      {
        method: 'POST',
        url: '/v1/revisions',
        body: JSON.stringify({ text: 'A sentence.' }),
        authorization: undefined,
        lastEventId: undefined,
      },
    ]);
  });

  it('lets the owner read and cancel a job, and keeps the signed id in the response', async () => {
    const id = await createJob();
    const owner = await bearer('owner');

    const read = await http().get(`/api/ai/revisions/${id}`).set('authorization', owner);
    expect([read.status, (read.body as { data: { id: string } }).data.id]).toEqual([200, id]);
    expect(received[0]).toMatchObject({ method: 'GET', url: `/v1/revisions/${SERVICE_JOB_ID}` });

    const cancel = await http().delete(`/api/ai/revisions/${id}`).set('authorization', owner);
    expect([cancel.status, (cancel.body as { data: { id: string } }).data.id]).toEqual([200, id]);
    expect(received[1]).toMatchObject({ method: 'DELETE', url: `/v1/revisions/${SERVICE_JOB_ID}` });
  });

  it.each([
    ['read', 'get', ''],
    ['stream', 'get', '/events'],
    ['cancel', 'delete', ''],
  ] as const)('hides a job from another user on %s', async (_case, method, suffix) => {
    const id = await createJob('owner');

    const res = await http()
      [method](`/api/ai/revisions/${id}${suffix}`)
      .set('authorization', await bearer('someone-else'));

    expect([res.status, codeOf(res)]).toEqual([404, 'AI_REVISION_NOT_FOUND']);
    expect(received).toHaveLength(0);
  });

  it('refuses unsigned and tampered job ids without calling the service', async () => {
    const id = await createJob();
    const owner = await bearer('owner');
    const otherJob = `${'b'.repeat(32)}.${id.split('.')[1]}`;

    for (const candidate of [SERVICE_JOB_ID, `${id}x`, otherJob, '..%2F..%2Fhealthz']) {
      const res = await http().get(`/api/ai/revisions/${candidate}`).set('authorization', owner);
      expect([candidate, res.status, codeOf(res)]).toEqual([
        candidate,
        404,
        'AI_REVISION_NOT_FOUND',
      ]);
    }
    expect(received).toHaveLength(0);
  });

  it('passes the event stream through and resumes from Last-Event-ID', async () => {
    const id = await createJob();

    const res = await http()
      .get(`/api/ai/revisions/${id}/events`)
      .set('authorization', await bearer('owner'))
      .set('last-event-id', '3')
      .buffer(true);

    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('text/event-stream');
    expect(res.headers['cache-control']).toBe('no-cache');
    expect(res.text).toBe(EVENTS);
    expect(received[0]).toMatchObject({
      url: `/v1/revisions/${SERVICE_JOB_ID}/events`,
      lastEventId: '3',
    });
  });

  it('delivers events as they happen and closes the service stream when the client leaves', async () => {
    const id = await createJob();
    const serviceClosed = new Promise<void>((resolve) => {
      onEvents = (res): void => {
        res.on('close', () => resolve());
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.write('id: 1\nevent: result\ndata: {}\n\n'); // còn đang mở: gateway không được chờ hết job
      };
    });

    const abort = new AbortController();
    const port = (app.getHttpServer().address() as AddressInfo).port;
    const res = await fetch(`http://127.0.0.1:${port}/api/ai/revisions/${id}/events`, {
      headers: { authorization: await bearer('owner') },
      signal: abort.signal,
    });
    const first = await res.body!.getReader().read();

    expect(Buffer.from(first.value!).toString()).toBe('id: 1\nevent: result\ndata: {}\n\n');
    abort.abort();
    await serviceClosed;
  });

  it('forwards feedback to the service', async () => {
    const feedback = { proposal_id: 'proposal-1', action: 'accepted' };
    const res = await http()
      .post('/api/ai/revisions/feedback')
      .set('authorization', await bearer('owner'))
      .send(feedback);

    expect(res.status).toBe(202);
    expect((res.body as { data: unknown }).data).toEqual({ stored: true, text_stored: false });
    expect(received[0]).toMatchObject({ url: '/v1/feedback', body: JSON.stringify(feedback) });
  });

  it('forwards a regenerate request and wraps the suggestion in the contract envelope', async () => {
    const payload = {
      text: 'A sentence.',
      paragraph: 'A sentence. Another one.',
      avoid: ['The sentence.'],
    };
    const res = await http()
      .post('/api/ai/revisions/regenerate')
      .set('authorization', await bearer('owner'))
      .send(payload);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      success: true,
      message: 'Suggestion regenerated',
      data: { text: 'A sentence.', status: 'proposed', proposal: 'One sentence.' },
    });
    expect(received[0]).toMatchObject({
      method: 'POST',
      url: '/v1/regenerate',
      body: JSON.stringify(payload),
    });
    expect(received[0].authorization).toBeUndefined();
  });

  it('maps a regenerate validation error to the contract error', async () => {
    canned = { status: 422, body: { detail: 'text is empty' } };

    const res = await http()
      .post('/api/ai/revisions/regenerate')
      .set('authorization', await bearer('owner'))
      .send({ text: ' ' });

    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      success: false,
      code: 'VALIDATION_FAILED',
      message: 'text is empty',
    });
  });

  it.each([
    [
      'job not found',
      404,
      { detail: 'job not found or expired' },
      {},
      404,
      'AI_REVISION_NOT_FOUND',
      'Revision job was not found or has expired',
      undefined,
    ],
    [
      'text too long',
      413,
      { detail: 'text is longer than 20000 characters' },
      {},
      413,
      'UPLOAD_TOO_LARGE',
      'text is longer than 20000 characters',
      undefined,
    ],
    [
      'service validation message',
      422,
      { detail: 'text is empty' },
      {},
      400,
      'VALIDATION_FAILED',
      'text is empty',
      undefined,
    ],
    [
      'pydantic validation',
      422,
      { detail: [{ loc: ['body', 'text'] }] },
      {},
      400,
      'VALIDATION_FAILED',
      'Request body is invalid',
      undefined,
    ],
    [
      'too many jobs',
      429,
      { detail: 'too many active jobs' },
      { 'retry-after': '30' },
      429,
      'AI_REVISION_BUSY',
      'Too many revision jobs are running',
      '30',
    ],
    [
      'models loading',
      503,
      { detail: 'models are loading' },
      { 'retry-after': '10' },
      503,
      'DEPENDENCY_UNAVAILABLE',
      'A backend service is unavailable',
      '10',
    ],
    [
      'service failure',
      500,
      { detail: 'C:\\secret\\path' },
      {},
      503,
      'DEPENDENCY_UNAVAILABLE',
      'A backend service is unavailable',
      undefined,
    ],
  ])(
    'maps %s to the contract error',
    async (_case, status, body, headers, expectedStatus, code, message, retryAfter) => {
      canned = { status, body, headers };

      const res = await http()
        .post('/api/ai/revisions')
        .set('authorization', await bearer('owner'))
        .send({ text: 'A sentence.' });

      expect(res.status).toBe(expectedStatus);
      expect(res.body).toEqual({ success: false, code, message });
      expect(res.headers['retry-after']).toBe(retryAfter);
    },
  );

  it.each([
    ['invalid JSON', '{not json', 400, 'VALIDATION_FAILED'],
    ['a non-object body', '["text"]', 400, 'VALIDATION_FAILED'],
    [
      'a body over the limit',
      JSON.stringify({ text: 'x'.repeat(300 * 1024) }),
      413,
      'UPLOAD_TOO_LARGE',
    ],
  ])('rejects %s without calling the service', async (_case, payload, status, code) => {
    const res = await http()
      .post('/api/ai/revisions')
      .set('authorization', await bearer('owner'))
      .set('content-type', 'application/json')
      .send(payload);

    expect([res.status, codeOf(res)]).toEqual([status, code]);
    expect(received).toHaveLength(0);
  });

  it('answers 503 when the service connection fails', async () => {
    dropConnections = true;

    const res = await http()
      .post('/api/ai/revisions')
      .set('authorization', await bearer('owner'))
      .send({ text: 'A sentence.' });

    expect([res.status, codeOf(res)]).toEqual([503, 'DEPENDENCY_UNAVAILABLE']);
  });

  it.each([
    ['get', '/api/ai/revisions'],
    ['post', `/api/ai/revisions/${SERVICE_JOB_ID}`],
    ['delete', `/api/ai/revisions/${SERVICE_JOB_ID}/events`],
    ['get', `/api/ai/revisions/${SERVICE_JOB_ID}/unknown`],
    ['get', `/api/ai/revisions/${SERVICE_JOB_ID}/events/extra`],
    ['get', '/api/ai/revisions/feedback'],
  ] as const)('answers ROUTE_NOT_FOUND for %s %s', async (method, path) => {
    const res = await http()
      [method](path)
      .set('authorization', await bearer('owner'));

    expect([res.status, codeOf(res)]).toEqual([404, 'ROUTE_NOT_FOUND']);
    expect(received).toHaveLength(0);
  });
});
