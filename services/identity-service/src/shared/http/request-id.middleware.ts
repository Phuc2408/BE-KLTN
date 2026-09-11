import { randomUUID } from 'node:crypto';
import { Injectable, type NestMiddleware } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';

export interface RequestWithId extends Request {
  requestId: string;
}

@Injectable()
export class RequestIdMiddleware implements NestMiddleware {
  use(request: RequestWithId, response: Response, next: NextFunction): void {
    const suppliedRequestId = request.header('x-request-id');
    request.requestId = suppliedRequestId?.slice(0, 128) || randomUUID();
    response.setHeader('x-request-id', request.requestId);
    next();
  }
}
