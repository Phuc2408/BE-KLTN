import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { AuthController } from './auth.controller';
import { AuthRepository } from './auth.repository';
import { AuthService } from './auth.service';
import { AccessTokenGuard } from './guards/access-token.guard';
import { PasswordHasher } from './password-hasher';
import { TokenService } from './token.service';
import {
  AuthConfigurationController,
  ContractAuthController,
  LocalSigningKeysController,
} from './contract-auth.controller';
import { ContractAuthService } from './contract-auth.service';
import { AuthInternalController } from './auth-internal.controller';
import { AuthMailService } from './auth-mail.service';
import { LocalBrowserSessionService } from './local-browser-session.service';
import { LocalBrowserSessionController } from './local-browser-session.controller';
import { AuthNoStoreInterceptor } from './auth-no-store.interceptor';

/**
 * Owns credentials and sessions. `UsersModule` and `AdminModule` import this
 * module for `AccessTokenGuard`, which resolves the caller from a bearer token.
 */
@Module({
  imports: [JwtModule.register({})],
  controllers: [
    AuthController,
    AuthConfigurationController,
    ContractAuthController,
    AuthInternalController,
    LocalSigningKeysController,
    LocalBrowserSessionController,
  ],
  providers: [
    AuthService,
    AuthRepository,
    PasswordHasher,
    TokenService,
    AccessTokenGuard,
    ContractAuthService,
    AuthMailService,
    LocalBrowserSessionService,
    AuthNoStoreInterceptor,
  ],
  exports: [AuthService, AccessTokenGuard, TokenService],
})
export class AuthModule {}
