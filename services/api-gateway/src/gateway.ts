import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Socket } from 'node:net';
import { JwtService } from '@nestjs/jwt';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { NextFunction, Request, Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import helmet from 'helmet';
import {
  createProxyMiddleware,
  debugProxyErrorsPlugin,
  proxyEventsPlugin,
  type RequestHandler,
} from 'http-proxy-middleware';
import { sendError } from './errors';
import { createRevisionHandler } from './revisions';

/*
 * Mỗi request từ frontend đi qua các bước theo thứ tự:
 *   1. Header bảo mật + CORS
 *   2. Giới hạn số lần gọi (rate limit)
 *   3. Tìm service phụ trách path
 *   4. Kiểm tra đăng nhập
 *   5. Chuyển tiếp request sang service
 * Bước nào không đạt thì trả lỗi ngay và dừng.
 */

// ---------------------------------------------------------------------------
// Danh sách route
// ---------------------------------------------------------------------------

/** Các route đăng nhập/đăng ký: không cần token, nhưng bị giới hạn chặt để chống dò mật khẩu. */
const AUTH_ROUTES = [
  '/api/v1/auth/login',
  '/api/v1/auth/register',
  '/api/v1/auth/forgot-password',
  '/api/v1/auth/reset-password',
  '/api/auth/register',
  '/api/auth/login',
  '/api/auth/forgot-password',
  '/api/auth/reset-password',
  '/api/auth/ftisu/login',
  '/api/auth/ftisu/register',
  '/api/auth/ftisu/forgot-password',
  '/api/auth/ftisu/reset-password',
];

interface ServiceRoute {
  /** `true` nếu path thuộc service này. Bảng route được xét từ trên xuống, route đầu tiên khớp sẽ thắng. */
  matches: (path: string) => boolean;
  /** `null` nghĩa là service chưa được triển khai. */
  proxy: ((req: Request, res: Response, next: NextFunction) => Promise<void>) | null;
}

// ---------------------------------------------------------------------------
// Hàm chính: main.ts gọi hàm này để lắp gateway
// ---------------------------------------------------------------------------

export function configureGateway(app: NestExpressApplication): void {
  const routes = buildServiceRoutes();
  const jwt = createJwtVerifier();

  // Bước 1: header bảo mật và CORS
  app.use(helmet());
  app.enableCors({
    origin: readEnv('CORS_ORIGINS').split(','),
    credentials: true,
    exposedHeaders: ['Retry-After'],
  });

  // Bước 2: rate limit, tính theo IP
  app.use('/api', createRateLimit(300));
  app.use(AUTH_ROUTES, createRateLimit(10));

  // Bước 3 đến 5
  app.use(async (req: Request, res: Response, next: NextFunction) => {
    res.locals.authContract = req.path.startsWith('/api/v1/auth/');
    // Không phải API (ví dụ /health) thì để Nest tự xử lý
    if (!req.path.startsWith('/api/')) {
      return next();
    }

    // Bước 3: tìm service phụ trách path này
    const route = routes.find((r) => r.matches(req.path));
    if (!route) {
      return sendError(res, 404, 'ROUTE_NOT_FOUND', 'No API operation matches this path');
    }

    // Bước 4: kiểm tra đăng nhập (route public thì bỏ qua)
    if (!isPublicRoute(req.method, req.path)) {
      let cookieResolved = false;
      // Provider tokens never enter the browser. Identity resolves the opaque
      // cookie and issues a request-scoped internal bearer for existing services.
      const ftisuCookie = readFtisuCookie(req.headers.cookie);
      const localCookie = readLocalCookie(req.headers.cookie);
      if (!req.headers.authorization && (ftisuCookie || localCookie)) {
        if (
          !['GET', 'HEAD', 'OPTIONS'].includes(req.method) &&
          !readEnv('CORS_ORIGINS')
            .split(',')
            .map((origin) => origin.trim())
            .includes(req.header('origin') ?? '')
        ) {
          return sendError(
            res,
            403,
            ftisuCookie ? 'FTISU_ORIGIN_INVALID' : 'CORS_ORIGIN_NOT_ALLOWED',
            'Request origin is not allowed',
          );
        }
        try {
          const response = await fetch(
            `${readEnv('IDENTITY_SERVICE_URL')}/internal/auth/${ftisuCookie ? 'ftisu' : 'local'}/resolve`,
            {
              method: 'POST',
              headers: {
                'content-type': 'application/json',
                'x-internal-api-token':
                  process.env.INTERNAL_API_TOKEN || readEnv('JWT_ACCESS_SECRET'),
              },
              body: JSON.stringify({ sessionToken: ftisuCookie || localCookie }),
              signal: AbortSignal.timeout(35_000),
              redirect: 'error',
            },
          );
          const result = (await response.json()) as {
            accessToken?: string;
            code?: string;
            message?: string;
          };
          if (!response.ok)
            return sendError(
              res,
              response.status,
              result.code ?? 'FTISU_SESSION_INVALID',
              result.message ?? 'FTISU session is unavailable',
            );
          if (!result.accessToken) throw new Error('Invalid identity response');
          req.headers.authorization = `Bearer ${result.accessToken}`;
          cookieResolved = true;
        } catch {
          return sendError(
            res,
            503,
            'DEPENDENCY_UNAVAILABLE',
            'FTISU session service is unavailable',
          );
        }
      }
      // Validate local session revocation and reload authoritative role changes
      // before forwarding to project/compile/AI services, not just at /me.
      if (!cookieResolved && req.headers.authorization?.startsWith('Bearer ')) {
        try {
          const response = await fetch(`${readEnv('IDENTITY_SERVICE_URL')}/internal/auth/resolve`, {
            method: 'POST',
            redirect: 'error',
            signal: AbortSignal.timeout(10_000),
            headers: {
              'content-type': 'application/json',
              'x-internal-api-token':
                process.env.INTERNAL_API_TOKEN || readEnv('JWT_ACCESS_SECRET'),
            },
            body: JSON.stringify({ accessToken: req.headers.authorization.slice(7) }),
          });
          const result = (await response.json()) as {
            accessToken?: string;
            code?: string;
            message?: string;
          };
          if (!response.ok)
            return sendError(
              res,
              response.status,
              result.code ?? 'AUTH_ACCESS_TOKEN_INVALID',
              result.message ?? 'Session is unavailable',
            );
          if (!result.accessToken) throw new Error('Invalid identity response');
          req.headers.authorization = `Bearer ${result.accessToken}`;
        } catch {
          return sendError(
            res,
            503,
            'DEPENDENCY_UNAVAILABLE',
            'Identity session service is unavailable',
          );
        }
      }
      const user = await verifyToken(jwt, req.headers.authorization);
      if (!user) {
        return sendError(
          res,
          401,
          'AUTH_ACCESS_TOKEN_INVALID',
          'Access token is missing or invalid',
        );
      }
      if (req.path.startsWith('/api/admin') && user.role !== 'admin') {
        return sendError(res, 403, 'ADMIN_REQUIRED', 'Administrator access is required');
      }
      res.locals.userId = user.sub;
    }

    // Bước 5: chuyển tiếp sang service
    if (!route.proxy) {
      return sendError(res, 503, 'DEPENDENCY_UNAVAILABLE', 'A backend service is unavailable');
    }
    // Only the FTISU identity endpoints need browser cookies. Other services
    // authenticate with the bearer resolved above and must never see this secret.
    if (!startsWith('/api/auth/ftisu')(req.path) && !startsWith('/api/auth/local')(req.path)) {
      const cookies = (req.headers.cookie ?? '')
        .split(';')
        .map((cookie) => cookie.trim())
        .filter((cookie) => cookie && !/^(ftisu_(session|oauth)|aio_session)\s*=/.test(cookie));
      if (cookies.length) req.headers.cookie = cookies.join('; ');
      else delete req.headers.cookie;
    }
    await route.proxy(req, res, next);
  });
}

// ---------------------------------------------------------------------------
// Bước 2: rate limit
// ---------------------------------------------------------------------------

function createRateLimit(maxPerMinute: number): ReturnType<typeof rateLimit> {
  return rateLimit({
    windowMs: 60_000,
    limit: maxPerMinute,
    standardHeaders: 'draft-7', // gửi kèm header Retry-After khi bị chặn
    legacyHeaders: false,
    handler: (req, res) => {
      res.locals.authContract = req.path.startsWith('/api/v1/auth/');
      sendError(res, 429, 'RATE_LIMITED', 'Too many requests');
    },
  });
}

// ---------------------------------------------------------------------------
// Bước 3: bảng định tuyến
// ---------------------------------------------------------------------------

function buildServiceRoutes(): ServiceRoute[] {
  const identity = createProxy(readEnv('IDENTITY_SERVICE_URL'));
  const project = createOptionalProxy(process.env.PROJECT_SERVICE_URL);
  const aiResearch = createOptionalProxy(
    process.env.AI_SERVICE_URL || process.env.AI_RESEARCH_SERVICE_URL,
    Number(process.env.AI_PROXY_TIMEOUT_MS ?? 120_000),
  );
  const compile = createOptionalProxy(process.env.COMPILE_SERVICE_URL);
  const revisions = process.env.REVISION_URL
    ? createRevisionHandler(process.env.REVISION_URL, readEnv('JWT_ACCESS_SECRET'))
    : null;

  return [
    { matches: startsWith('/api/auth'), proxy: identity },
    { matches: startsWith('/api/v1/auth'), proxy: identity },
    { matches: startsWith('/api/v1/oauth/jwks'), proxy: identity },
    { matches: startsWith('/api/users'), proxy: identity },
    { matches: startsWith('/api/admin'), proxy: identity },
    // Phải đứng trước /api/projects: biên dịch nằm dưới path project nhưng do compile-service xử lý
    { matches: (path) => COMPILATIONS.test(path), proxy: compile },
    { matches: startsWith('/api/projects'), proxy: project },
    { matches: startsWith('/api/invitations'), proxy: project },
    // Hội nghị, bài nộp và thông báo cũng do project-service xử lý
    { matches: startsWith('/api/conferences'), proxy: project },
    { matches: startsWith('/api/papers'), proxy: project },
    { matches: startsWith('/api/notifications'), proxy: project },
    // Phải đứng trước /api/ai: revision là service riêng, không nằm trong ai-service
    { matches: startsWith('/api/ai/revisions'), proxy: revisions },
    { matches: startsWith('/api/ai'), proxy: aiResearch },
    { matches: startsWith('/api/research'), proxy: aiResearch },
  ];
}

/** `/api/projects/{projectId}/compilations` và mọi path con của nó. */
const COMPILATIONS = /^\/api\/projects\/[^/]+\/compilations(\/|$)/;

/** `/api/projects` khớp `/api/projects` và `/api/projects/1`, nhưng không khớp `/api/projectsX`. */
function startsWith(prefix: string): (path: string) => boolean {
  return (path) => path === prefix || path.startsWith(`${prefix}/`);
}

// ---------------------------------------------------------------------------
// Bước 4: kiểm tra đăng nhập
// ---------------------------------------------------------------------------

/** Các route không cần đăng nhập, đúng với `security: []` trong contract. */
function isPublicRoute(method: string, path: string): boolean {
  if (
    (method === 'GET' && path === '/api/auth/local/session') ||
    (method === 'POST' && ['/api/auth/local/refresh', '/api/auth/local/logout'].includes(path))
  )
    return true;
  if (method === 'GET' && path === '/api/auth/config') return true;
  if (method === 'GET' && path === '/api/v1/oauth/jwks') return true;
  if (
    method === 'POST' &&
    ['/api/v1/auth/refresh', '/api/v1/auth/logout', '/api/v1/auth/verify'].includes(path)
  )
    return true;
  const ftisuGet = ['config', 'start', 'callback', 'session'];
  const ftisuPost = ['login', 'register', 'refresh', 'logout', 'forgot-password', 'reset-password'];
  if (
    (method === 'GET' && ftisuGet.some((route) => path === `/api/auth/ftisu/${route}`)) ||
    (method === 'POST' && ftisuPost.some((route) => path === `/api/auth/ftisu/${route}`))
  )
    return true;
  // Refresh cũng public: frontend gửi kèm token đã hết hạn khi xin token mới
  if (method === 'POST' && [...AUTH_ROUTES, '/api/auth/refresh'].includes(path)) {
    return true;
  }

  // GET /api/invitations/:token — người được mời xem lời mời trước khi đăng nhập
  const parts = path.split('/'); // ['', 'api', 'invitations', '<token>']
  return method === 'GET' && parts.length === 4 && parts[2] === 'invitations' && parts[3] !== '';
}

function readFtisuCookie(header: string | undefined): string {
  const matches = (header ?? '')
    .split(';')
    .map((item) => item.trim())
    .filter((item) => item.startsWith('ftisu_session='));
  const value = matches.length === 1 ? matches[0].slice('ftisu_session='.length) : '';
  return /^[A-Za-z0-9_-]{43}$/.test(value) ? value : '';
}

function readLocalCookie(header: string | undefined): string {
  const matches = (header ?? '')
    .split(';')
    .map((item) => item.trim())
    .filter((item) => item.startsWith('aio_session='));
  const value = matches.length === 1 ? matches[0].slice('aio_session='.length) : '';
  return /^[A-Za-z0-9_-]{43}$/.test(value) ? value : '';
}

function createJwtVerifier(): JwtService {
  // Phải trùng secret, issuer, audience với identity-service (nơi cấp token)
  return new JwtService({
    secret: readEnv('JWT_ACCESS_SECRET'),
    verifyOptions: {
      algorithms: ['HS256'],
      issuer: readEnv('JWT_ISSUER'),
      audience: readEnv('JWT_AUDIENCE'),
    },
  });
}

/** Trả về thông tin trong token nếu hợp lệ, ngược lại trả về `null`. */
async function verifyToken(
  jwt: JwtService,
  authorizationHeader: string | undefined,
): Promise<{ role?: string; sub?: string } | null> {
  if (!authorizationHeader?.startsWith('Bearer ')) {
    return null;
  }

  const token = authorizationHeader.slice('Bearer '.length);
  try {
    const claims = await jwt.verifyAsync<{ typ?: string; role?: string; sub?: string }>(token);
    return claims.typ === 'access' ? claims : null; // chỉ nhận access token, không nhận loại khác
  } catch {
    return null; // sai chữ ký, hết hạn, sai issuer...
  }
}

// ---------------------------------------------------------------------------
// Bước 5: chuyển tiếp request sang service
// ---------------------------------------------------------------------------

function createOptionalProxy(
  serviceUrl: string | undefined,
  timeoutMs = 30_000,
): RequestHandler | null {
  return serviceUrl ? createProxy(serviceUrl, timeoutMs) : null;
}

function createProxy(serviceUrl: string, timeoutMs = 30_000): RequestHandler {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new Error('Proxy timeout must be a positive number');
  }
  return createProxyMiddleware({
    target: serviceUrl,
    changeOrigin: true, // đổi header Host thành địa chỉ của service
    xfwd: true, // thêm X-Forwarded-For để service biết IP gốc của người dùng
    proxyTimeout: timeoutMs,
    // Bỏ trang lỗi mặc định của thư viện (dạng text, lộ địa chỉ nội bộ) để tự trả lỗi JSON
    ejectPlugins: true,
    plugins: [debugProxyErrorsPlugin, proxyEventsPlugin],
    on: {
      proxyRes: removeServiceCorsHeaders,
      error: handleServiceError,
    },
  });
}

/** CORS do gateway quyết định; bỏ header CORS của service để không bị ghi đè. */
function removeServiceCorsHeaders(serviceResponse: IncomingMessage): void {
  for (const header of Object.keys(serviceResponse.headers)) {
    if (header.startsWith('access-control-')) {
      delete serviceResponse.headers[header];
    }
  }
}

/** Service không phản hồi (tắt, sập, quá 30 giây). */
function handleServiceError(
  _error: Error,
  _req: IncomingMessage,
  res: ServerResponse | Socket,
): void {
  // Thư viện dùng chung hàm này cho cả WebSocket, lúc đó `res` là Socket chứ không phải HTTP response
  if ('setHeader' in res) {
    sendError(res, 503, 'DEPENDENCY_UNAVAILABLE', 'A backend service is unavailable');
  } else {
    res.destroy();
  }
}

// ---------------------------------------------------------------------------
// Tiện ích
// ---------------------------------------------------------------------------

/** Đọc biến môi trường bắt buộc; thiếu thì gateway dừng ngay khi khởi động. */
function readEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`${name} is required`);
  }
  return value;
}
