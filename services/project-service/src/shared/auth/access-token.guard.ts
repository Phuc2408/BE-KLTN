import { HttpStatus, Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { readEnv } from '../env';
import { ApiException } from '../http';
import type { AuthenticatedRequest } from './current-user.decorator';

interface AccessTokenClaims {
  sub?: string;
  typ?: string;
  name?: string;
  email?: string;
  role?: string;
  academicRole?: string;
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
      const claims = await this.jwt.verifyAsync<AccessTokenClaims>(token);
      if (claims.typ !== 'access' || !claims.sub) throw new Error('not an access token');
      // Tokens issued before the name claim existed carry no name; they expire within minutes.
      request.user = {
        id: claims.sub,
        name: claims.name ?? '',
        email: claims.email ?? '',
        role: claims.role,
        academicRole: claims.academicRole,
      };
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
