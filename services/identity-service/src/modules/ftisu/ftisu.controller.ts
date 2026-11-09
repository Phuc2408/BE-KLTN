import { Body, Controller, Get, HttpCode, Post, Query, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { ApiException } from '../../shared/http/api-exception';
import { readCookie } from './ftisu.crypto';
import { FtisuService } from './ftisu.service';

export const FTISU_SESSION_COOKIE = 'ftisu_session';
const TRANSACTION_COOKIE = 'ftisu_oauth';

@Controller('auth/ftisu')
export class FtisuController {
  constructor(private readonly ftisu: FtisuService) {}

  @Get('config')
  config(@Res({ passthrough: true }) response: Response): unknown {
    this.noCache(response);
    return this.ftisu.status();
  }

  @Get('start')
  async start(@Query('next') next: unknown, @Res() response: Response): Promise<void> {
    this.noCache(response);
    const started = await this.ftisu.start(next);
    response.cookie(TRANSACTION_COOKIE, started.transaction, {
      httpOnly: true, sameSite: 'lax', secure: this.secure,
      path: '/api/auth/ftisu/callback', maxAge: 600_000,
    });
    response.redirect(302, started.url);
  }

  @Get('callback')
  async callback(@Query() query: Record<string, unknown>, @Req() request: Request, @Res() response: Response): Promise<void> {
    this.noCache(response);
    response.clearCookie(TRANSACTION_COOKIE, { path: '/api/auth/ftisu/callback', httpOnly: true, sameSite: 'lax', secure: this.secure });
    try {
      const result = await this.ftisu.callback(query, readCookie(request.headers.cookie, TRANSACTION_COOKIE));
      this.setSession(response, result.session);
      const destination = new URL('/auth/ftisu/complete', this.ftisu.provider.options.frontendUrl);
      destination.searchParams.set('next', result.next);
      response.redirect(303, destination.toString());
    } catch (error) {
      const destination = new URL('/auth/login', this.ftisu.provider.options.frontendUrl);
      destination.searchParams.set('ftisu_error', error instanceof ApiException ? error.code : 'FTISU_LOGIN_FAILED');
      response.redirect(303, destination.toString());
    }
  }

  @Get('session')
  async session(@Req() request: Request, @Res({ passthrough: true }) response: Response): Promise<unknown> {
    this.noCache(response);
    const session = await this.ftisu.session(this.sessionCookie(request));
    return { success: true, message: 'FTISU session', data: session.user };
  }

  @Post('refresh')
  @HttpCode(200)
  async refresh(@Req() request: Request, @Res({ passthrough: true }) response: Response): Promise<unknown> {
    this.browserRequest(request, response);
    const session = await this.ftisu.session(this.sessionCookie(request), true);
    return { success: true, message: 'FTISU session refreshed', data: session.user };
  }

  @Post('logout')
  @HttpCode(200)
  async logout(@Req() request: Request, @Res({ passthrough: true }) response: Response): Promise<unknown> {
    this.browserRequest(request, response);
    try { await this.ftisu.logout(this.sessionCookie(request)); }
    finally { response.clearCookie(FTISU_SESSION_COOKIE, { httpOnly: true, sameSite: 'lax', secure: this.secure, path: '/api' }); }
    return { success: true, message: 'Đã đăng xuất FTISU.' };
  }

  @Post('login')
  @HttpCode(200)
  async login(@Body() input: Record<string, unknown>, @Req() request: Request, @Res({ passthrough: true }) response: Response): Promise<unknown> {
    this.browserRequest(request, response);
    const raw = await this.ftisu.login(input);
    this.setSession(response, raw);
    const session = await this.ftisu.session(raw);
    return { success: true, message: 'Đã đăng nhập FTISU.', data: session.user };
  }

  @Post('register')
  @HttpCode(200)
  register(@Body() input: Record<string, unknown>, @Req() request: Request, @Res({ passthrough: true }) response: Response): Promise<unknown> {
    this.browserRequest(request, response);
    return this.passwordAction('register', input);
  }

  @Post('forgot-password')
  @HttpCode(200)
  forgotPassword(@Body() input: Record<string, unknown>, @Req() request: Request, @Res({ passthrough: true }) response: Response): Promise<unknown> {
    this.browserRequest(request, response);
    return this.passwordAction('forgot-password', input);
  }

  @Post('reset-password')
  @HttpCode(200)
  resetPassword(@Body() input: Record<string, unknown>, @Req() request: Request, @Res({ passthrough: true }) response: Response): Promise<unknown> {
    this.browserRequest(request, response);
    return this.passwordAction('reset-password', input);
  }

  @Get('me')
  async me(@Req() request: Request, @Res({ passthrough: true }) response: Response): Promise<unknown> {
    this.noCache(response);
    const result = await this.ftisu.session(this.sessionCookie(request), false, 'me');
    const record = result.result ?? {};
    const fields = ['id', 'email', 'full_name', 'roles', 'permissions'];
    return { success: true, data: Object.fromEntries(fields.filter(key => key in record).map(key => [key, record[key]])) };
  }

  @Get('verify')
  async verify(@Req() request: Request, @Res({ passthrough: true }) response: Response): Promise<unknown> {
    this.noCache(response);
    const result = await this.ftisu.session(this.sessionCookie(request), false, 'verify');
    // Never return the upstream access/refresh token, even to the signed-in browser.
    return { success: true, data: { active: result.result?.active === true, status: result.result?.status } };
  }

  @Post('change-password')
  @HttpCode(200)
  async changePassword(@Body() input: Record<string, unknown>, @Req() request: Request,
    @Res({ passthrough: true }) response: Response): Promise<unknown> {
    this.browserRequest(request, response);
    await this.ftisu.changePassword(this.sessionCookie(request), input);
    return { success: true, message: 'Đã đổi mật khẩu FTISU.' };
  }

  private async passwordAction(action: 'register' | 'forgot-password' | 'reset-password', input: Record<string, unknown>): Promise<unknown> {
    await this.ftisu.passwordAction(action, input);
    return { success: true, message: 'FTISU đã tiếp nhận yêu cầu.' };
  }
  private sessionCookie(request: Request): string { return readCookie(request.headers.cookie, FTISU_SESSION_COOKIE); }
  private get secure(): boolean { return this.ftisu.provider.options.frontendUrl.startsWith('https:'); }
  private noCache(response: Response): void {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('Referrer-Policy', 'no-referrer');
  }
  private browserRequest(request: Request, response: Response): void {
    this.noCache(response);
    this.ftisu.assertBrowserOrigin(request.header('origin'));
  }
  private setSession(response: Response, raw: string): void {
    response.cookie(FTISU_SESSION_COOKIE, raw, { httpOnly: true, sameSite: 'lax', secure: this.secure,
      path: '/api', maxAge: 7 * 24 * 60 * 60 * 1000 });
  }
}

@Controller('internal/auth/ftisu')
export class FtisuInternalController {
  constructor(private readonly ftisu: FtisuService) {}

  @Post('resolve')
  @HttpCode(200)
  async resolve(@Body() input: { sessionToken?: string }, @Req() request: Request,
    @Res({ passthrough: true }) response: Response): Promise<unknown> {
    response.setHeader('Cache-Control', 'no-store');
    this.ftisu.assertInternal(request.header('x-internal-api-token'));
    const session = await this.ftisu.session(typeof input.sessionToken === 'string' ? input.sessionToken : '');
    return { accessToken: session.accessToken };
  }
}
