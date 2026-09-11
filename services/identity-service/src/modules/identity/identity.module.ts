import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { IdentityService } from './application/identity.service';
import { IDENTITY_REPOSITORY } from './domain/identity.repository';
import { TypeormIdentityRepository } from './infrastructure/persistence/typeorm-identity.repository';
import { PasswordHasher } from './infrastructure/security/password-hasher';
import { TokenService } from './infrastructure/security/token.service';
import { AccessTokenGuard } from './presentation/http/access-token.guard';
import { AuthController } from './presentation/http/auth.controller';
import { UsersController } from './presentation/http/users.controller';

@Module({
  imports: [JwtModule.register({})],
  controllers: [AuthController, UsersController],
  providers: [
    IdentityService,
    PasswordHasher,
    TokenService,
    AccessTokenGuard,
    TypeormIdentityRepository,
    { provide: IDENTITY_REPOSITORY, useExisting: TypeormIdentityRepository },
  ],
  exports: [IdentityService],
})
export class IdentityModule {}
