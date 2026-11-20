import { timingSafeEqual } from 'node:crypto';
import { Body, Controller, Headers, HttpCode, Post } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { IsString, MaxLength, MinLength } from 'class-validator';
import { ApiException } from '../../shared/http/api-exception';
import { AuthService } from './auth.service';
import { TokenService } from './token.service';
import { LocalBrowserSessionService } from './local-browser-session.service';

class ResolveLocalTokenRequest {
  @IsString() @MinLength(1) @MaxLength(16384) accessToken!: string;
}
class ResolveBrowserSessionRequest {
  @IsString() @MinLength(43) @MaxLength(43) sessionToken!: string;
}

/** Never routed through the public gateway. Checks revocation and current roles. */
@Controller('internal/auth')
export class AuthInternalController {
  constructor(
    private readonly auth: AuthService,
    private readonly tokens: TokenService,
    private readonly config: ConfigService,
    private readonly browsers: LocalBrowserSessionService,
  ) {}

  @Post('resolve')
  @HttpCode(200)
  async resolve(
    @Body() input: ResolveLocalTokenRequest,
    @Headers('x-internal-api-token') credential?: string,
  ): Promise<{ accessToken: string }> {
    this.assertInternal(credential);
    const account = await this.auth.authenticateAccessToken(input.accessToken);
    const claims = await this.tokens.verifyAccessToken(input.accessToken);
    return { accessToken: await this.tokens.issueAccessToken(account, claims.sid, claims.scope) };
  }

  @Post('local/resolve')
  @HttpCode(200)
  async resolveBrowser(
    @Body() input: ResolveBrowserSessionRequest,
    @Headers('x-internal-api-token') credential?: string,
  ): Promise<{ accessToken: string }> {
    this.assertInternal(credential);
    const resolved = await this.browsers.resolve(input.sessionToken);
    return { accessToken: resolved.accessToken };
  }

  private assertInternal(credential?: string): void {
    const expected =
      this.config.get<string>('ftisu.internalToken') ||
      this.config.getOrThrow<string>('jwt.accessSecret');
    const left = Buffer.from(credential ?? '');
    const right = Buffer.from(expected);
    if (left.length !== right.length || !timingSafeEqual(left, right))
      throw new ApiException('INTERNAL_API_FORBIDDEN', 'Internal request required', 403);
  }
}
