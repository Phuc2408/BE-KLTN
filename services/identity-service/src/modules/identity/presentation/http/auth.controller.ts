import { Body, Controller, HttpCode, HttpStatus, Post, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { IdentityService } from '../../application/identity.service';
import type { Account } from '../../domain/account';
import type { ClientContext } from '../../domain/identity.repository';
import type { RequestWithId } from '../../../../shared/http/request-id.middleware';
import {
  ForgotPasswordRequestDto,
  LoginRequestDto,
  RefreshRequestDto,
  RegisterRequestDto,
  ResetPasswordRequestDto,
} from './auth.dto';
import { AccessTokenGuard } from './access-token.guard';
import { CurrentAccount } from './current-account.decorator';

@Controller('auth')
export class AuthController {
  constructor(private readonly identityService: IdentityService) {}

  @Post('register')
  async register(@Body() input: RegisterRequestDto): Promise<unknown> {
    return this.identityService.register(input);
  }

  @Post('login')
  @HttpCode(HttpStatus.OK)
  async login(
    @Body() input: LoginRequestDto,
    @Req() request: Request & Partial<RequestWithId>,
  ): Promise<unknown> {
    return this.identityService.login(input.email, input.password, this.clientContext(request));
  }

  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  async refresh(
    @Body() input: RefreshRequestDto,
    @Req() request: Request & Partial<RequestWithId>,
  ): Promise<unknown> {
    return this.identityService.refresh(input.refreshToken, this.clientContext(request));
  }

  @Post('logout')
  @UseGuards(AccessTokenGuard)
  @HttpCode(HttpStatus.NO_CONTENT)
  async logout(
    @Body() input: RefreshRequestDto,
    @CurrentAccount() account: Account,
  ): Promise<void> {
    await this.identityService.logout(input.refreshToken, account.id);
  }

  @Post('forgot-password')
  @HttpCode(HttpStatus.ACCEPTED)
  async forgotPassword(
    @Body() input: ForgotPasswordRequestDto,
    @Req() request: Request & Partial<RequestWithId>,
  ): Promise<unknown> {
    return this.identityService.forgotPassword(input.email, this.clientContext(request));
  }

  @Post('reset-password')
  @HttpCode(HttpStatus.OK)
  async resetPassword(
    @Body() input: ResetPasswordRequestDto,
    @Req() request: Request & Partial<RequestWithId>,
  ): Promise<unknown> {
    return this.identityService.resetPassword(
      input.token,
      input.password,
      this.clientContext(request),
    );
  }

  private clientContext(request: Request & Partial<RequestWithId>): ClientContext {
    return {
      ipAddress: request.ip,
      userAgent: request.header('user-agent'),
      requestId: request.requestId,
    };
  }
}
