import {
  createParamDecorator,
  HttpStatus,
  Injectable,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import type { Request } from 'express';
import { readEnv } from '../../shared/env';
import { ApiException } from '../../shared/http';

interface AuthenticatedRequest extends Request {
  userId: string;
}

/**
 * The gateway already rejects bad tokens; the service verifies again so it
 * never trusts a caller that reached it some other way. Tokens are issued by
 * identity-service with the same secret, issuer, and audience.
 */
@Injectable()
export class AccessTokenGuard implements CanActivate {
  private readonly jwt = new JwtService({
    secret: readEnv('JWT_ACCESS_SECRET'),
    verifyOptions: {
      algorithms: ['HS256'],
      issuer: readEnv('JWT_ISSUER'),
      audience: readEnv('JWT_AUDIENCE'),
    },
  });

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const [scheme, token] = request.header('authorization')?.split(' ') ?? [];
    try {
      if (scheme !== 'Bearer' || !token) throw new Error('missing bearer token');
      const claims = await this.jwt.verifyAsync<{ sub?: string; typ?: string }>(token);
      if (claims.typ !== 'access' || !claims.sub) throw new Error('not an access token');
      request.userId = claims.sub;
      return true;
    } catch {
      throw new ApiException(
        'AUTH_ACCESS_TOKEN_INVALID',
        'Access token is missing or invalid',
        HttpStatus.UNAUTHORIZED,
      );
    }
  }
}

export const CurrentUserId = createParamDecorator(
  (_data: unknown, context: ExecutionContext): string =>
    context.switchToHttp().getRequest<AuthenticatedRequest>().userId,
);
