import { createParamDecorator, type ExecutionContext } from '@nestjs/common';
import type { Request } from 'express';
import type { AccountOrmEntity } from '../../../database/entities/account.orm-entity';

export interface AuthenticatedRequest extends Request {
  account: AccountOrmEntity;
}

export const CurrentAccount = createParamDecorator(
  (_data: unknown, context: ExecutionContext): AccountOrmEntity =>
    context.switchToHttp().getRequest<AuthenticatedRequest>().account,
);
