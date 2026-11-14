import {
  Body,
  Controller,
  Get,
  HttpCode,
  Post,
  Req,
  Res,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import type { Response } from 'express';
import type { AccountOrmEntity } from '../../database/entities/account.orm-entity';
import { clientContext, type ContextualRequest } from '../../shared/http/client-context';
import { AuthService } from './auth.service';
import { ContractAuthService } from './contract-auth.service';
import { CurrentAccount } from './decorators/current-account.decorator';
import {
  type AuthEnvelope,
  type TokenSet,
  type IdentityUser,
  type AuthConfiguration,
  type ContractVerificationResult,
  authResult,
  ContractChangePasswordRequest,
  ContractForgotPasswordRequest,
  ContractLoginRequest,
  ContractLogoutRequest,
  ContractRefreshRequest,
  ContractRegisterRequest,
  ContractResetPasswordRequest,
  ContractVerifyRequest,
} from './dto/ftisu-contract.dto';
import { AccessTokenGuard } from './guards/access-token.guard';
import { TokenService } from './token.service';
import { LocalBrowserSessionService } from './local-browser-session.service';
import { AuthNoStoreInterceptor } from './auth-no-store.interceptor';

/** FTISU-compatible public API. Legacy /auth routes are kept during migration. */
@Controller('v1/auth')
@UseInterceptors(AuthNoStoreInterceptor)
export class ContractAuthController {
  constructor(
    private readonly service: ContractAuthService,
    private readonly auth: AuthService,
    private readonly browserSessions: LocalBrowserSessionService,
  ) {}

  @Post('login')
  @HttpCode(200)
  async login(
    @Body() input: ContractLoginRequest,
    @Req() req: ContextualRequest,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AuthEnvelope<TokenSet & { user: IdentityUser }>> {
    if (req.headers.origin) this.browserSessions.assertOrigin(req.headers.origin);
    const result = await this.service.login(input, req.headers.authorization, clientContext(req));
    if (req.headers.origin)
      await this.browserSessions.establish(
        result.access_token,
        req.header('x-aio-remember') === 'true',
        res,
      );
    return authResult(result);
  }
  @Post('register')
  @HttpCode(200)
  async register(
    @Body() input: ContractRegisterRequest,
    @Req() req: ContextualRequest,
  ): Promise<AuthEnvelope<{ message: string }>> {
    return authResult(await this.service.register(input, req.headers.authorization));
  }
  @Post('refresh')
  @HttpCode(200)
  async refresh(
    @Body() input: ContractRefreshRequest,
    @Req() req: ContextualRequest,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AuthEnvelope<TokenSet>> {
    if (req.headers.origin) this.browserSessions.assertOrigin(req.headers.origin);
    const result = await this.service.refresh(input, req.headers.authorization, clientContext(req));
    if (req.headers.origin)
      await this.browserSessions.establish(
        result.access_token,
        req.header('x-aio-remember') === 'true',
        res,
      );
    return authResult(result);
  }
  @Post('logout')
  @HttpCode(200)
  async logout(
    @Body() input: ContractLogoutRequest,
    @Req() req: ContextualRequest,
  ): Promise<AuthEnvelope<{ message: string }>> {
    await this.service.logout(input, req.headers.authorization);
    return authResult({ message: 'Đã đăng xuất.' });
  }
  @Get('me')
  @UseGuards(AccessTokenGuard)
  async me(
    @CurrentAccount() account: AccountOrmEntity,
    @Req() req: ContextualRequest,
  ): Promise<AuthEnvelope<IdentityUser>> {
    return authResult(await this.service.me(account, req.headers.authorization!));
  }
  @Post('verify')
  @HttpCode(200)
  async verify(
    @Body() input: ContractVerifyRequest,
    @Req() req: ContextualRequest,
  ): Promise<AuthEnvelope<ContractVerificationResult>> {
    return authResult(await this.service.verify(input, req.headers.authorization));
  }
  @Post('forgot-password')
  @HttpCode(200)
  async forgotPassword(
    @Body() input: ContractForgotPasswordRequest,
    @Req() req: ContextualRequest,
  ): Promise<{ message: string }> {
    const result = await this.auth.forgotPassword(input.email, clientContext(req), true);
    // The published endpoint's response schema references Message directly.
    return { message: result.message };
  }
  @Post('reset-password')
  @HttpCode(200)
  async resetPassword(
    @Body() input: ContractResetPasswordRequest,
    @Req() req: ContextualRequest,
  ): Promise<AuthEnvelope<{ message: string }>> {
    this.service.assertPasswords(input.new_password, input.confirm_password);
    const result = await this.auth.resetPassword(
      input.token,
      input.new_password,
      clientContext(req),
    );
    return authResult({ message: result.message });
  }
  @Post('change-password')
  @HttpCode(200)
  @UseGuards(AccessTokenGuard)
  async changePassword(
    @Body() input: ContractChangePasswordRequest,
    @CurrentAccount() account: AccountOrmEntity,
    @Req() req: ContextualRequest,
  ): Promise<AuthEnvelope<{ message: string }>> {
    return authResult(
      await this.service.changePassword(account, input, req.headers.authorization!),
    );
  }
}

@Controller('auth/config')
@UseInterceptors(AuthNoStoreInterceptor)
export class AuthConfigurationController {
  constructor(private readonly service: ContractAuthService) {}
  @Get() get(): AuthConfiguration {
    return this.service.configuration();
  }
}

@Controller('v1/oauth/jwks')
export class LocalSigningKeysController {
  constructor(private readonly tokens: TokenService) {}
  @Get() get(): ReturnType<TokenService['publicKeys']> {
    return this.tokens.publicKeys();
  }
}
