import { Body, Controller, HttpCode, Post, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { ResolveFtisuSessionRequestDto } from './dto/resolve-ftisu-session-request.dto';
import type { ResolveFtisuSessionResponseDto } from './dto/resolve-ftisu-session-response.dto';
import { sessionInvalid } from './ftisu.repository';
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
    @Body() input: ResolveFtisuSessionRequestDto,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<ResolveFtisuSessionResponseDto> {
    response.setHeader('Cache-Control', 'no-store');
    this.ftisu.assertInternal(request.header('x-internal-api-token'));
    const session = await this.ftisu.session(input.sessionToken ?? '');
    // A session read without an account action always issues a local token.
    if (!session.accessToken) throw sessionInvalid();
    return { accessToken: session.accessToken };
  }
}
