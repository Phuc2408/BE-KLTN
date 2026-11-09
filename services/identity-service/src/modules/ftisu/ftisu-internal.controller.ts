import { Body, Controller, HttpCode, Post, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { FtisuService } from './ftisu.service';

/**
 * Called by api-gateway only, outside the `/api` prefix: turns the opaque
 * FTISU session cookie into a short-lived local access token.
 */
@Controller('internal/auth/ftisu')
export class FtisuInternalController {
  constructor(private readonly ftisu: FtisuService) {}

  @Post('resolve')
  @HttpCode(200)
  async resolve(
    @Body() input: { sessionToken?: string },
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<unknown> {
    response.setHeader('Cache-Control', 'no-store');
    this.ftisu.assertInternal(request.header('x-internal-api-token'));
    const session = await this.ftisu.session(
      typeof input.sessionToken === 'string' ? input.sessionToken : '',
    );
    return { accessToken: session.accessToken };
  }
}
