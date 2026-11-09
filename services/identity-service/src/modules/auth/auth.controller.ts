import { Body, Controller, HttpCode, HttpStatus, Post, Req, UseGuards } from '@nestjs/common';
import type { AccountOrmEntity } from '../../database/entities/account.orm-entity';
import type { MessageResponseDto } from '../../shared/dto/message-response.dto';
import { clientContext, type ContextualRequest } from '../../shared/http/client-context';
import { AuthService } from './auth.service';
import { CurrentAccount } from './decorators/current-account.decorator';
import { ForgotPasswordRequestDto } from './dto/forgot-password-request.dto';
import { LoginRequestDto } from './dto/login-request.dto';
import type { LoginResponseDto } from './dto/login-response.dto';
import { RefreshRequestDto } from './dto/refresh-request.dto';
import type { RefreshResponseDto } from './dto/refresh-response.dto';
import { RegisterRequestDto } from './dto/register-request.dto';
import type { RegisterResponseDto } from './dto/register-response.dto';
import { ResetPasswordRequestDto } from './dto/reset-password-request.dto';
import { AccessTokenGuard } from './guards/access-token.guard';

@Controller('auth')
export class AuthController {
  constructor(private readonly authService: AuthService) {}

  @Post('register')
  async register(@Body() input: RegisterRequestDto): Promise<RegisterResponseDto> {
    return this.authService.register(input);
  }

  @Post('login')
  @HttpCode(HttpStatus.OK)
  async login(
    @Body() input: LoginRequestDto,
    @Req() request: ContextualRequest,
  ): Promise<LoginResponseDto> {
    return this.authService.login(input.email, input.password, clientContext(request));
  }

  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  async refresh(
    @Body() input: RefreshRequestDto,
    @Req() request: ContextualRequest,
  ): Promise<RefreshResponseDto> {
    return this.authService.refresh(input.refreshToken, clientContext(request));
  }

  @Post('logout')
  @UseGuards(AccessTokenGuard)
  @HttpCode(HttpStatus.NO_CONTENT)
  async logout(
    @Body() input: RefreshRequestDto,
    @CurrentAccount() account: AccountOrmEntity,
  ): Promise<void> {
    await this.authService.logout(input.refreshToken, account.id);
  }

  @Post('forgot-password')
  @HttpCode(HttpStatus.ACCEPTED)
  async forgotPassword(
    @Body() input: ForgotPasswordRequestDto,
    @Req() request: ContextualRequest,
  ): Promise<MessageResponseDto> {
    return this.authService.forgotPassword(input.email, clientContext(request));
  }

  @Post('reset-password')
  @HttpCode(HttpStatus.OK)
  async resetPassword(
    @Body() input: ResetPasswordRequestDto,
    @Req() request: ContextualRequest,
  ): Promise<MessageResponseDto> {
    return this.authService.resetPassword(input.token, input.password, clientContext(request));
  }
}
