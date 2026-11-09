import { timingSafeEqual } from 'node:crypto';
import { HttpStatus, Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import type { Request } from 'express';
import { readEnv } from '../../../shared/env';
import { ApiException } from '../../../shared/http';

/**
 * Admits only other backend services. /internal routes are not proxied by the
 * gateway; the shared token is a second barrier in case the network is not.
 */
@Injectable()
export class InternalTokenGuard implements CanActivate {
  private readonly expected = Buffer.from(readEnv('INTERNAL_API_TOKEN'));

  canActivate(context: ExecutionContext): boolean {
    const supplied = Buffer.from(
      context.switchToHttp().getRequest<Request>().header('x-internal-token') ?? '',
    );
    if (supplied.length !== this.expected.length || !timingSafeEqual(supplied, this.expected)) {
      throw new ApiException(
        'INTERNAL_TOKEN_INVALID',
        'Internal token is missing or invalid',
        HttpStatus.UNAUTHORIZED,
      );
    }
    return true;
  }
}
