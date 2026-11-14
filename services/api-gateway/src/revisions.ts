import { createHmac, timingSafeEqual } from 'node:crypto';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream } from 'node:stream/web';
import type { Request, Response } from 'express';
import { sendError } from './errors';

/*
 * Cầu nối tới academic revision service. Service này chạy riêng và không có xác thực.
 * Khác các route khác, ở đây không chuyển nguyên response vì:
 *   - Service trả JSON thô và lỗi `{detail}`, còn contract cần `{success, ...}`.
 *   - Service không biết user là ai. Job chứa văn bản của người viết, nên job id trả
 *     cho frontend được ký kèm user: user khác có biết id cũng không đọc hay hủy được.
 */

const PREFIX = '/api/ai/revisions';
const SERVICE_JOB_ID = /^[0-9a-f]{32}$/;
const REQUEST_TIMEOUT_MS = 30_000;
// Service giới hạn 20.000 ký tự; khi escape thành JSON, văn bản có thể dài ra vài lần.
const MAX_BODY_BYTES = 256 * 1024;

export function createRevisionHandler(
  serviceUrl: string,
  signingSecret: string,
): (req: Request, res: Response) => Promise<void> {
  const baseUrl = serviceUrl.replace(/\/+$/, '');

  const sign = (jobId: string, userId: string): string => {
    const mac = createHmac('sha256', signingSecret)
      .update(`revision-job:${userId}:${jobId}`)
      .digest('base64url');
    return `${jobId}.${mac}`;
  };

  /** Trả về job id của service nếu token đúng là do user này tạo, ngược lại trả về `null`. */
  const openToken = (token: string, userId: string): string | null => {
    const jobId = token.split('.')[0];
    if (!SERVICE_JOB_ID.test(jobId)) {
      return null;
    }
    const expected = Buffer.from(sign(jobId, userId));
    const actual = Buffer.from(token);
    return expected.length === actual.length && timingSafeEqual(expected, actual) ? jobId : null;
  };

  const call = (method: string, path: string, body?: unknown): Promise<globalThis.Response> =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers: body === undefined ? undefined : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

  const createJob = async (req: Request, res: Response, userId: string): Promise<void> => {
    const body = await readJsonBody(req, res);
    if (body === undefined) return;
    const upstream = await call('POST', '/v1/revisions', body);
    if (!upstream.ok) return sendServiceError(upstream, res);
    const job = (await upstream.json()) as { id: string };
    sendData(res, upstream.status, 'Revision job created', { ...job, id: sign(job.id, userId) });
  };

  /** Một gợi ý khác cho một câu. Service trả kết quả ngay, không tạo job, nên không cần ký id. */
  const regenerate = async (req: Request, res: Response): Promise<void> => {
    const body = await readJsonBody(req, res);
    if (body === undefined) return;
    const upstream = await call('POST', '/v1/regenerate', body);
    if (!upstream.ok) return sendServiceError(upstream, res);
    sendData(res, upstream.status, 'Suggestion regenerated', await upstream.json());
  };

  const sendFeedback = async (req: Request, res: Response): Promise<void> => {
    const body = await readJsonBody(req, res);
    if (body === undefined) return;
    const upstream = await call('POST', '/v1/feedback', body);
    if (!upstream.ok) return sendServiceError(upstream, res);
    sendData(res, upstream.status, 'Feedback recorded', await upstream.json());
  };

  const relayJob = async (
    res: Response,
    method: 'GET' | 'DELETE',
    jobId: string,
    token: string,
  ): Promise<void> => {
    const upstream = await call(method, `/v1/revisions/${jobId}`);
    if (!upstream.ok) return sendServiceError(upstream, res);
    const job = (await upstream.json()) as object;
    const message = method === 'GET' ? 'Revision job retrieved' : 'Revision job cancellation requested';
    sendData(res, upstream.status, message, { ...job, id: token });
  };

  /** Chuyển nguyên luồng SSE. Không đặt timeout tổng vì một job có thể chạy vài phút. */
  const streamEvents = async (req: Request, res: Response, jobId: string): Promise<void> => {
    const abort = new AbortController();
    res.on('close', () => abort.abort());

    const lastEventId = req.headers['last-event-id'];
    const upstream = await fetch(`${baseUrl}/v1/revisions/${jobId}/events`, {
      headers: {
        accept: 'text/event-stream',
        ...(typeof lastEventId === 'string' ? { 'last-event-id': lastEventId } : {}),
      },
      signal: abort.signal,
    });
    if (!upstream.ok || !upstream.body) return sendServiceError(upstream, res);

    res.writeHead(200, {
      'content-type': 'text/event-stream',
      'cache-control': 'no-cache',
      'x-accel-buffering': 'no',
    });
    res.flushHeaders();
    try {
      await pipeline(Readable.fromWeb(upstream.body as ReadableStream), res);
    } catch {
      res.destroy(); // một trong hai đầu đã ngắt; frontend kết nối lại bằng Last-Event-ID
    }
  };

  return async (req, res) => {
    const userId = res.locals.userId as string | undefined;
    if (!userId) {
      return sendError(res, 401, 'AUTH_ACCESS_TOKEN_INVALID', 'Access token is missing or invalid');
    }

    // Path đã được gateway xác nhận bắt đầu bằng PREFIX: ['', '<id, feedback hoặc regenerate>', 'events']
    const [, first, second, extra] = req.path.slice(PREFIX.length).split('/');
    const { method } = req;
    const isJobPath = Boolean(first) && first !== 'feedback' && first !== 'regenerate' && extra === undefined;
    const isEvents = second === 'events';
    const isKnownJobRoute =
      isJobPath &&
      ((second === undefined && (method === 'GET' || method === 'DELETE')) ||
        (isEvents && method === 'GET'));

    try {
      if (first === undefined && method === 'POST') {
        return await createJob(req, res, userId);
      }
      if (first === 'feedback' && second === undefined && method === 'POST') {
        return await sendFeedback(req, res);
      }
      if (first === 'regenerate' && second === undefined && method === 'POST') {
        return await regenerate(req, res);
      }
      if (!isKnownJobRoute) {
        return sendError(res, 404, 'ROUTE_NOT_FOUND', 'No API operation matches this path');
      }

      // User khác nhận cùng lỗi với job không tồn tại, để không lộ job có tồn tại hay không.
      const jobId = openToken(first, userId);
      if (!jobId) {
        return sendJobNotFound(res);
      }
      if (isEvents) {
        return await streamEvents(req, res, jobId);
      }
      return await relayJob(res, method, jobId, first);
    } catch {
      // Frontend đã ngắt thì không còn ai để trả lời
      if (!res.destroyed) {
        sendError(res, 503, 'DEPENDENCY_UNAVAILABLE', 'A backend service is unavailable');
      }
    }
  };
}

function sendData(res: Response, status: number, message: string, data: unknown): void {
  res.status(status).json({ success: true, message, data });
}

function sendJobNotFound(res: Response): void {
  sendError(res, 404, 'AI_REVISION_NOT_FOUND', 'Revision job was not found or has expired');
}

/** Đổi lỗi của service sang mã lỗi trong contract. */
async function sendServiceError(upstream: globalThis.Response, res: Response): Promise<void> {
  const retryAfter = upstream.headers.get('retry-after');
  if (retryAfter) {
    res.setHeader('Retry-After', retryAfter);
  }

  switch (upstream.status) {
    case 404:
      return sendJobNotFound(res);
    case 413:
      return sendError(res, 413, 'UPLOAD_TOO_LARGE', await readDetail(upstream, 'Text is too long'));
    case 422:
      return sendError(res, 400, 'VALIDATION_FAILED', await readDetail(upstream, 'Request body is invalid'));
    case 429:
      return sendError(res, 429, 'AI_REVISION_BUSY', 'Too many revision jobs are running');
    default:
      return sendError(res, 503, 'DEPENDENCY_UNAVAILABLE', 'A backend service is unavailable');
  }
}

/** `detail` của FastAPI là chuỗi khi service tự báo lỗi, là mảng khi lỗi validation của Pydantic. */
async function readDetail(upstream: globalThis.Response, fallback: string): Promise<string> {
  const body = (await upstream.json().catch(() => undefined)) as { detail?: unknown } | undefined;
  return typeof body?.detail === 'string' ? body.detail : fallback;
}

/** Đọc JSON từ request. Nếu không hợp lệ thì trả lỗi luôn và trả về `undefined`. */
async function readJsonBody(req: Request, res: Response): Promise<object | undefined> {
  const chunks: Buffer[] = [];
  let size = 0;
  // Đọc hết thay vì dừng giữa chừng: hủy stream của request sẽ đóng socket trước khi kịp trả lỗi
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size <= MAX_BODY_BYTES) {
      chunks.push(chunk as Buffer);
    }
  }
  if (size > MAX_BODY_BYTES) {
    sendError(res, 413, 'UPLOAD_TOO_LARGE', 'Request body is too large');
    return undefined;
  }

  try {
    const body: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (typeof body === 'object' && body !== null && !Array.isArray(body)) {
      return body;
    }
  } catch {
    // Xử lý chung bên dưới
  }
  sendError(res, 400, 'VALIDATION_FAILED', 'Request body must be a JSON object');
  return undefined;
}
