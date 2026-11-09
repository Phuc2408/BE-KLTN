import type { ServerResponse } from 'node:http';

/** Trả lỗi theo format `ErrorResponse` của contract. */
export function sendError(res: ServerResponse, status: number, code: string, message: string): void {
  if (res.headersSent) {
    res.destroy(); // đã gửi dở dữ liệu thì không thể trả lỗi nữa, chỉ có thể ngắt kết nối
    return;
  }
  res.statusCode = status;
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify({ success: false, code, message }));
}
