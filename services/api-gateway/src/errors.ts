import type { ServerResponse } from 'node:http';

/** Trả lỗi theo format `ErrorResponse` của contract. */
export function sendError(
  res: ServerResponse,
  status: number,
  code: string,
  message: string,
): void {
  if (res.headersSent) {
    res.destroy(); // đã gửi dở dữ liệu thì không thể trả lỗi nữa, chỉ có thể ngắt kết nối
    return;
  }
  res.statusCode = status;
  res.setHeader('content-type', 'application/json');
  const canonical = (res as ServerResponse & { locals?: { authContract?: boolean } }).locals
    ?.authContract;
  const mapped =
    code === 'AUTH_ACCESS_TOKEN_INVALID'
      ? 'INVALID_TOKEN'
      : code === 'ACCOUNT_BANNED'
        ? 'ACCOUNT_INACTIVE'
        : code === 'DEPENDENCY_UNAVAILABLE'
          ? 'TEMPORARILY_UNAVAILABLE'
          : code;
  if (canonical && code === 'ACCOUNT_BANNED') res.statusCode = 403;
  res.end(
    JSON.stringify(
      canonical
        ? { success: false, error: { code: mapped, message } }
        : { success: false, code, message },
    ),
  );
}
