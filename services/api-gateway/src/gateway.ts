import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Socket } from 'node:net';
import { JwtService } from '@nestjs/jwt';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { NextFunction, Request, Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import helmet from 'helmet';
import Redis from 'ioredis';
import {
  createProxyMiddleware,
  debugProxyErrorsPlugin,
  proxyEventsPlugin,
  type RequestHandler,
} from 'http-proxy-middleware';

/*
 * Mỗi request từ frontend đi qua các bước theo thứ tự:
 *   1. Header bảo mật + CORS
 *   2. Giới hạn số lần gọi (rate limit)
 *   3. Tìm service phụ trách path
 *   4. Kiểm tra đăng nhập và tài khoản có bị ban không
 *   5. Chuyển tiếp request sang service
 * Bước nào không đạt thì trả lỗi ngay và dừng.
 */

// ---------------------------------------------------------------------------
// Danh sách route
// ---------------------------------------------------------------------------

/** Các route đăng nhập/đăng ký: không cần token, nhưng bị giới hạn chặt để chống dò mật khẩu. */
const AUTH_ROUTES = [
  '/api/auth/register',
  '/api/auth/login',
  '/api/auth/forgot-password',
  '/api/auth/reset-password',
];

interface ServiceRoute {
  /** Path bắt đầu bằng tiền tố này sẽ được chuyển tới service tương ứng. */
  prefix: string;
  /** `null` nghĩa là service chưa được triển khai. */
  proxy: RequestHandler | null;
}

// ---------------------------------------------------------------------------
// Hàm chính: main.ts gọi hàm này để lắp gateway
// ---------------------------------------------------------------------------

/** Trả `true` nếu tài khoản đang bị ban; ném lỗi nếu không kiểm tra được. */
export type BanCheck = (accountId: string) => Promise<boolean>;

export function configureGateway(app: NestExpressApplication, isBanned: BanCheck): void {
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
    // Không phải API (ví dụ /health) thì để Nest tự xử lý
    if (!req.path.startsWith('/api/')) {
      return next();
    }

    // Bước 3: tìm service phụ trách path này
    const route = routes.find((r) => matchesPrefix(req.path, r.prefix));
    if (!route) {
      return sendError(res, 404, 'ROUTE_NOT_FOUND', 'No API operation matches this path');
    }

    // Bước 4: kiểm tra đăng nhập (route public thì bỏ qua)
    if (!isPublicRoute(req.method, req.path)) {
      const user = await verifyToken(jwt, req.headers.authorization);
      if (!user) {
        return sendError(
          res,
          401,
          'AUTH_ACCESS_TOKEN_INVALID',
          'Access token is missing or invalid',
        );
      }
      // Token còn hạn nhưng tài khoản vừa bị ban: chặn ngay, không đợi token hết hạn
      let banned: boolean;
      try {
        banned = await isBanned(user.sub);
      } catch {
        // Không biết được trạng thái ban thì không cho qua
        return sendError(res, 503, 'DEPENDENCY_UNAVAILABLE', 'A backend service is unavailable');
      }
      if (banned) {
        return sendError(res, 423, 'ACCOUNT_BANNED', 'Account is banned');
      }
      if (req.path.startsWith('/api/admin') && user.role !== 'admin') {
        return sendError(res, 403, 'ADMIN_REQUIRED', 'Administrator access is required');
      }
    }

    // Bước 5: chuyển tiếp sang service
    if (!route.proxy) {
      return sendError(res, 503, 'DEPENDENCY_UNAVAILABLE', 'A backend service is unavailable');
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
    message: { success: false, code: 'RATE_LIMITED', message: 'Too many requests' },
  });
}

// ---------------------------------------------------------------------------
// Bước 3: bảng định tuyến
// ---------------------------------------------------------------------------

function buildServiceRoutes(): ServiceRoute[] {
  const identity = createProxy(readEnv('IDENTITY_SERVICE_URL'));
  const project = createOptionalProxy(process.env.PROJECT_SERVICE_URL);
  const aiResearch = createOptionalProxy(process.env.AI_RESEARCH_SERVICE_URL);

  return [
    { prefix: '/api/auth', proxy: identity },
    { prefix: '/api/users', proxy: identity },
    { prefix: '/api/admin', proxy: identity },
    { prefix: '/api/projects', proxy: project },
    { prefix: '/api/invitations', proxy: project },
    { prefix: '/api/ai', proxy: aiResearch },
    { prefix: '/api/research', proxy: aiResearch },
  ];
}

/** `/api/projects` khớp `/api/projects` và `/api/projects/1`, nhưng không khớp `/api/projectsX`. */
function matchesPrefix(path: string, prefix: string): boolean {
  return path === prefix || path.startsWith(`${prefix}/`);
}

// ---------------------------------------------------------------------------
// Bước 4: kiểm tra đăng nhập
// ---------------------------------------------------------------------------

/** Các route không cần đăng nhập, đúng với `security: []` trong contract. */
function isPublicRoute(method: string, path: string): boolean {
  // Refresh cũng public: frontend gửi kèm token đã hết hạn khi xin token mới
  if (method === 'POST' && [...AUTH_ROUTES, '/api/auth/refresh'].includes(path)) {
    return true;
  }

  // GET /api/invitations/:token — người được mời xem lời mời trước khi đăng nhập
  const parts = path.split('/'); // ['', 'api', 'invitations', '<token>']
  return method === 'GET' && parts.length === 4 && parts[2] === 'invitations' && parts[3] !== '';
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
): Promise<{ sub: string; role?: string } | null> {
  if (!authorizationHeader?.startsWith('Bearer ')) {
    return null;
  }

  const token = authorizationHeader.slice('Bearer '.length);
  try {
    const claims = await jwt.verifyAsync<{ typ?: string; sub?: string; role?: string }>(token);
    // chỉ nhận access token có chủ sở hữu, không nhận loại khác
    return claims.typ === 'access' && claims.sub ? { sub: claims.sub, role: claims.role } : null;
  } catch {
    return null; // sai chữ ký, hết hạn, sai issuer...
  }
}

/**
 * Khi admin ban một tài khoản, identity-service ghi khóa `identity:banned:{id}`
 * vào Redis, sống bằng thời hạn access token. Xem contracts/authorization.md.
 */
export function createRedisBanCheck(): BanCheck {
  const redis = new Redis(readEnv('REDIS_URL'), {
    maxRetriesPerRequest: 1,
    commandTimeout: 1_000, // Redis treo thì trả 503 sau 1 giây, không giữ request mãi
  });
  return async (accountId) => (await redis.exists(`identity:banned:${accountId}`)) === 1;
}

// ---------------------------------------------------------------------------
// Bước 5: chuyển tiếp request sang service
// ---------------------------------------------------------------------------

function createOptionalProxy(serviceUrl: string | undefined): RequestHandler | null {
  return serviceUrl ? createProxy(serviceUrl) : null;
}

function createProxy(serviceUrl: string): RequestHandler {
  return createProxyMiddleware({
    target: serviceUrl,
    changeOrigin: true, // đổi header Host thành địa chỉ của service
    xfwd: true, // thêm X-Forwarded-For để service biết IP gốc của người dùng
    proxyTimeout: 30_000,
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

/** Trả lỗi theo format `ErrorResponse` của contract. */
function sendError(res: ServerResponse, status: number, code: string, message: string): void {
  if (res.headersSent) {
    res.destroy(); // đã gửi dở dữ liệu thì không thể trả lỗi nữa, chỉ có thể ngắt kết nối
    return;
  }
  res.statusCode = status;
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify({ success: false, code, message }));
}
