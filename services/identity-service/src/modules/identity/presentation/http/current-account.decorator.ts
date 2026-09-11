import { createParamDecorator, type ExecutionContext } from '@nestjs/common';
import type { Request } from 'express';
import type { Account } from '../../domain/account';

export interface AuthenticatedRequest extends Request {
  account: Account;
}

export const CurrentAccount = createParamDecorator(
  (_data: unknown, context: ExecutionContext): Account =>
    context.switchToHttp().getRequest<AuthenticatedRequest>().account,
);
