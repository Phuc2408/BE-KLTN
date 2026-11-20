import { Body, Controller, Get, HttpCode, Post, Query, Req, Res, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import type { MessageResponseDto } from '../../shared/dto/message-response.dto';
import { ApiException } from '../../shared/http/api-exception';
import type { UserProfileResponseDto } from '../users/dto/user-profile-response.dto';
import { type FtisuAccountResponseDto } from './dto/ftisu-account-response.dto';
import type { FtisuCallbackQueryDto } from './dto/ftisu-callback-query.dto';
import { FtisuChangePasswordRequestDto } from './dto/ftisu-change-password-request.dto';
import type { FtisuConfigurationDto } from './dto/ftisu-configuration.dto';
import { FtisuForgotPasswordRequestDto } from './dto/ftisu-forgot-password-request.dto';
import { FtisuLoginRequestDto } from './dto/ftisu-login-request.dto';
import { FtisuRegisterRequestDto } from './dto/ftisu-register-request.dto';
import { FtisuResetPasswordRequestDto } from './dto/ftisu-reset-password-request.dto';
import { FtisuStartQueryDto } from './dto/ftisu-start-query.dto';
import type { FtisuVerifyResponseDto } from './dto/ftisu-verify-response.dto';
import { readCookie } from './ftisu.crypto';
import { FtisuService } from './ftisu.service';
import { AccessTokenGuard } from '../auth/guards/access-token.guard';
import { CurrentAccount } from '../auth/decorators/current-account.decorator';
import { TokenService } from '../auth/token.service';
import type { AccountOrmEntity } from '../../database/entities/account.orm-entity';
import { parseIdentityUser } from '../auth/identity-user';
import type { TokenVerificationStatus } from '../auth/dto/ftisu-contract.dto';

export const FTISU_SESSION_COOKIE = 'ftisu_session';
const TRANSACTION_COOKIE = 'ftisu_oauth';
/** Answer to register and password-recovery requests that FTISU has accepted. */
const ACCEPTED: MessageResponseDto = { success: true, message: 'FTISU received the request.' };

@Controller('auth/ftisu')
export class FtisuController {
  constructor(
    private readonly ftisu: FtisuService,
    private readonly tokens: TokenService,
  ) {}

  @Get('config')
  config(@Res({ passthrough: true }) response: Response): FtisuConfigurationDto {
    this.noCache(response);
    return this.ftisu.status();
  }

  @Get('start')
  async start(@Query() query: FtisuStartQueryDto, @Res() response: Response): Promise<void> {
    this.noCache(response);
    const started = await this.ftisu.start(query.next);
    response.cookie(TRANSACTION_COOKIE, started.transaction, {
      httpOnly: true,
      sameSite: 'lax',
      secure: this.secure,
      path: '/api/auth/ftisu/callback',
      maxAge: 600_000,
    });
    response.redirect(302, started.url);
  }

  @Get('callback')
  async callback(
    @Query() query: FtisuCallbackQueryDto,
    @Req() request: Request,
    @Res() response: Response,
  ): Promise<void> {
    this.noCache(response);
    response.clearCookie(TRANSACTION_COOKIE, {
      path: '/api/auth/ftisu/callback',
      httpOnly: true,
      sameSite: 'lax',
      secure: this.secure,
    });
    try {
      const result = await this.ftisu.callback(
        query,
        readCookie(request.headers.cookie, TRANSACTION_COOKIE),
      );
      this.setSession(response, result.session);
      const destination = new URL('/auth/ftisu/complete', this.ftisu.provider.options.frontendUrl);
      destination.searchParams.set('next', result.next);
      response.redirect(303, destination.toString());
    } catch (error) {
      const destination = new URL('/auth/login', this.ftisu.provider.options.frontendUrl);
      destination.searchParams.set(
        'ftisu_error',
        error instanceof ApiException ? error.code : 'FTISU_LOGIN_FAILED',
      );
      response.redirect(303, destination.toString());
    }
  }

  @Post('link/start')
  @HttpCode(200)
  @UseGuards(AccessTokenGuard)
  async startLink(
    @Body() input: FtisuStartQueryDto,
    @CurrentAccount() account: AccountOrmEntity,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<{ success: true; data: { authorizationUrl: string } }> {
    this.browserRequest(request, response);
    if (account.authProvider !== 'local')
      throw new ApiException('FTISU_ALREADY_LINKED', 'The account is already managed by FTISU.', 409);
    const claims = await this.tokens.verifyAccessToken(request.headers.authorization!.slice(7));
    const started = await this.ftisu.start(input.next, {
      accountId: account.id,
      sessionId: claims.sid,
    });
    response.cookie(TRANSACTION_COOKIE, started.transaction, {
      httpOnly: true,
      sameSite: 'lax',
      secure: this.secure,
      path: '/api/auth/ftisu/callback',
      maxAge: 600_000,
    });
    return { success: true, data: { authorizationUrl: started.url } };
  }

  @Get('session')
  async session(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<UserProfileResponseDto> {
    this.noCache(response);
    const session = await this.ftisu.session(this.sessionCookie(request));
    return { success: true, message: 'FTISU session', data: session.user };
  }

  @Post('refresh')
  @HttpCode(200)
  async refresh(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<UserProfileResponseDto> {
    this.browserRequest(request, response);
    const session = await this.ftisu.session(this.sessionCookie(request), true);
    return { success: true, message: 'FTISU session refreshed', data: session.user };
  }

  @Post('logout')
  @HttpCode(200)
  async logout(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<MessageResponseDto> {
    this.browserRequest(request, response);
    try {
      await this.ftisu.logout(this.sessionCookie(request));
    } finally {
      response.clearCookie('aio_session', { path: '/' });
      response.clearCookie(TRANSACTION_COOKIE, { path: '/api/auth/ftisu/callback' });
      response.clearCookie(FTISU_SESSION_COOKIE, {
        httpOnly: true,
        sameSite: 'lax',
        secure: this.secure,
        path: '/api',
      });
    }
    return { success: true, message: 'Signed out of FTISU.' };
  }

  @Post('login')
  @HttpCode(200)
  async login(
    @Body() input: FtisuLoginRequestDto,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<UserProfileResponseDto> {
    this.browserRequest(request, response);
    const raw = await this.ftisu.login(input);
    this.setSession(response, raw);
    const session = await this.ftisu.session(raw);
    return { success: true, message: 'Signed in with FTISU.', data: session.user };
  }

  @Post('register')
  @HttpCode(200)
  async register(
    @Body() input: FtisuRegisterRequestDto,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<MessageResponseDto> {
    this.browserRequest(request, response);
    await this.ftisu.register(input);
    return ACCEPTED;
  }

  @Post('forgot-password')
  @HttpCode(200)
  async forgotPassword(
    @Body() input: FtisuForgotPasswordRequestDto,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<MessageResponseDto> {
    this.browserRequest(request, response);
    await this.ftisu.forgotPassword(input);
    return ACCEPTED;
  }

  @Post('reset-password')
  @HttpCode(200)
  async resetPassword(
    @Body() input: FtisuResetPasswordRequestDto,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<MessageResponseDto> {
    this.browserRequest(request, response);
    await this.ftisu.resetPassword(input);
    return ACCEPTED;
  }

  @Get('me')
  async me(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<FtisuAccountResponseDto> {
    this.noCache(response);
    const result = await this.ftisu.session(this.sessionCookie(request), false, 'me');
    const record = result.result ?? {};
    return {
      success: true,
      data: parseIdentityUser(record),
    };
  }

  @Get('verify')
  async verify(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<FtisuVerifyResponseDto> {
    this.noCache(response);
    const result = await this.ftisu.session(this.sessionCookie(request), false, 'verify');
    const status = result.result?.status;
    if (
      status !== undefined &&
      !['valid', 'expired', 'revoked', 'invalid'].includes(status as string)
    ) {
      throw new ApiException(
        'FTISU_INVALID_IDENTITY',
        'FTISU returned an invalid token status.',
        503,
      );
    }
    // Never return the upstream access/refresh token, even to the signed-in browser.
    return {
      success: true,
      data: {
        active: result.result?.active === true,
        status: status as TokenVerificationStatus | undefined,
      },
    };
  }

  @Post('change-password')
  @HttpCode(200)
  async changePassword(
    @Body() input: FtisuChangePasswordRequestDto,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<MessageResponseDto> {
    this.browserRequest(request, response);
    await this.ftisu.changePassword(this.sessionCookie(request), input);
    return { success: true, message: 'FTISU password changed.' };
  }

  private sessionCookie(request: Request): string {
    return readCookie(request.headers.cookie, FTISU_SESSION_COOKIE);
  }
  private get secure(): boolean {
    return this.ftisu.provider.options.frontendUrl.startsWith('https:');
  }
  private noCache(response: Response): void {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('Referrer-Policy', 'no-referrer');
  }
  private browserRequest(request: Request, response: Response): void {
    this.noCache(response);
    this.ftisu.assertBrowserOrigin(request.header('origin'));
  }
  private setSession(response: Response, raw: string): void {
    response.clearCookie('aio_session', { path: '/' });
    response.cookie(FTISU_SESSION_COOKIE, raw, {
      httpOnly: true,
      sameSite: 'lax',
      secure: this.secure,
      path: '/api',
      maxAge: 7 * 24 * 60 * 60 * 1000,
    });
  }
}
