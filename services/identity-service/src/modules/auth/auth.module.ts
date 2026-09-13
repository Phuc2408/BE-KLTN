import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { AuthController } from './auth.controller';
import { AuthRepository } from './auth.repository';
import { AuthService } from './auth.service';
import { AccessTokenGuard } from './guards/access-token.guard';
import { PasswordHasher } from './password-hasher';
import { TokenService } from './token.service';

/**
 * Owns credentials and sessions. `UsersModule` and `AdminModule` import this
 * module for `AccessTokenGuard`, which resolves the caller from a bearer token.
 */
@Module({
  imports: [JwtModule.register({})],
  controllers: [AuthController],
  providers: [AuthService, AuthRepository, PasswordHasher, TokenService, AccessTokenGuard],
  exports: [AuthService, AccessTokenGuard, TokenService],
})
export class AuthModule {}
