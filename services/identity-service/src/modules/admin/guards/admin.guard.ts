import { CanActivate, ExecutionContext, HttpStatus, Injectable } from '@nestjs/common';
import type { Request } from 'express';
import { ApiException } from '../../../shared/http/api-exception';
import type { AuthenticatedRequest } from '../../auth/decorators/current-account.decorator';

/**
 * Runs after `AccessTokenGuard`, which has already rejected banned accounts.
 * Administrator rights never imply project access; see contracts/authorization.md.
 */
@Injectable()
export class AdminGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<Request & Partial<AuthenticatedRequest>>();
    if (request.account?.role !== 'admin') {
      throw new ApiException(
        'ADMIN_REQUIRED',
        'This operation requires an active administrator account',
        HttpStatus.FORBIDDEN,
      );
    }
    return true;
  }
}
