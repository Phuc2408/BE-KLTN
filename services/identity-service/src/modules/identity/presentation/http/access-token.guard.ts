import { CanActivate, ExecutionContext, HttpStatus, Injectable } from '@nestjs/common';
import type { Request } from 'express';
import { IdentityService } from '../../application/identity.service';
import { ApiException } from '../../../../shared/http/api-exception';
import type { AuthenticatedRequest } from './current-account.decorator';

@Injectable()
export class AccessTokenGuard implements CanActivate {
  constructor(private readonly identityService: IdentityService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<Request & Partial<AuthenticatedRequest>>();
    const [scheme, token] = request.header('authorization')?.split(' ') ?? [];
    if (scheme !== 'Bearer' || !token) {
      throw new ApiException(
        'AUTH_ACCESS_TOKEN_INVALID',
        'Access token is missing or invalid',
        HttpStatus.UNAUTHORIZED,
      );
    }

    request.account = await this.identityService.authenticateAccessToken(token);
    return true;
  }
}
