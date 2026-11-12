import { createParamDecorator, type ExecutionContext } from '@nestjs/common';
import type { Request } from 'express';

/** The caller, as described by the access token. */
export interface AuthenticatedUser {
  id: string;
  name: string;
  email: string;
  /** Account role (`user` or `admin`); conferences read it to decide who may run one. */
  role?: string;
  /** Set for FTISU accounts, where lecturers are advisors. */
  academicRole?: string;
}

export interface AuthenticatedRequest extends Request {
  user: AuthenticatedUser;
}

/** Injects the caller that `AccessTokenGuard` attached to the request. */
export const CurrentUser = createParamDecorator(
  (_data: unknown, context: ExecutionContext): AuthenticatedUser =>
    context.switchToHttp().getRequest<AuthenticatedRequest>().user,
);
