import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { AdminController } from './admin.controller';
import { AdminRepository } from './admin.repository';
import { AdminService } from './admin.service';
import { BanList } from './ban-list';
import { AdminGuard } from './guards/admin.guard';

/**
 * Administrator account controls. Imports `AuthModule` for `AccessTokenGuard`
 * and `TokenService`; administrator rights never imply project access, see
 * `contracts/authorization.md`.
 */
@Module({
  imports: [AuthModule],
  controllers: [AdminController],
  providers: [AdminService, AdminRepository, AdminGuard, BanList],
})
export class AdminModule {}
