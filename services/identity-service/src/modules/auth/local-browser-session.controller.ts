import { Controller, Get, HttpCode, Post, Req, Res, UseInterceptors } from '@nestjs/common';
import type { Request, Response } from 'express';
import { LocalBrowserSessionService, localSessionCookie } from './local-browser-session.service';
import type { AuthEnvelope } from './dto/ftisu-contract.dto';
import type { UserDto } from '../users/dto/user.dto';
import { AuthNoStoreInterceptor } from './auth-no-store.interceptor';

/** AIO BFF endpoints; the provider-compatible /v1/auth endpoints stay separate. */
@Controller('auth/local')
@UseInterceptors(AuthNoStoreInterceptor)
export class LocalBrowserSessionController {
  constructor(private readonly sessions: LocalBrowserSessionService) {}
  @Get('session')
  async session(@Req() req: Request): Promise<AuthEnvelope<UserDto>> {
    const resolved = await this.sessions.resolve(localSessionCookie(req.headers.cookie));
    return { success: true, data: resolved.user };
  }
  @Post('refresh')
  @HttpCode(200)
  async refresh(@Req() req: Request): Promise<AuthEnvelope<UserDto>> {
    this.sessions.assertOrigin(req.headers.origin);
    const resolved = await this.sessions.resolve(localSessionCookie(req.headers.cookie));
    return { success: true, data: resolved.user };
  }
  @Post('logout')
  @HttpCode(200)
  async logout(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AuthEnvelope<{ message: string }>> {
    this.sessions.assertOrigin(req.headers.origin);
    try {
      await this.sessions.logout(localSessionCookie(req.headers.cookie));
    } finally {
      this.sessions.clearCookies(res);
    }
    return { success: true, data: { message: 'Đã đăng xuất.' } };
  }
}
