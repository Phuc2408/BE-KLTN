import type { Request } from 'express';
import type { RequestWithId } from './request-id.middleware';

export type ContextualRequest = Request & Partial<RequestWithId>;

/** Caller metadata recorded on sessions and audit events. Never holds secrets. */
export interface ClientContext {
  ipAddress?: string;
  userAgent?: string;
  requestId?: string;
}

export function clientContext(request: ContextualRequest): ClientContext {
  return {
    ipAddress: request.ip,
    userAgent: request.header('user-agent'),
    requestId: request.requestId,
  };
}
