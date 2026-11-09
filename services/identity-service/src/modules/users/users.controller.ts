import { Body, Controller, Get, Patch, UseGuards } from '@nestjs/common';
import type { AccountOrmEntity } from '../../database/entities/account.orm-entity';
import { CurrentAccount } from '../auth/decorators/current-account.decorator';
import { AccessTokenGuard } from '../auth/guards/access-token.guard';
import { UpdateProfileRequestDto } from './dto/update-profile-request.dto';
import type { UserProfileResponseDto } from './dto/user-profile-response.dto';
import { UsersService } from './users.service';
import { ApiException } from '../../shared/http/api-exception';

@Controller('users')
@UseGuards(AccessTokenGuard)
export class UsersController {
  constructor(private readonly usersService: UsersService) {}

  @Get('profile')
  profile(@CurrentAccount() account: AccountOrmEntity): UserProfileResponseDto {
    return this.usersService.profile(account);
  }

  @Patch('profile')
  async updateProfile(
    @CurrentAccount() account: AccountOrmEntity,
    @Body() input: UpdateProfileRequestDto,
  ): Promise<UserProfileResponseDto> {
    if (account.authProvider === 'ftisu') {
      throw new ApiException('FTISU_PROFILE_MANAGED', 'Thông tin tài khoản này được quản lý tại FTISU LMS.', 409);
    }
    return this.usersService.updateProfile(account.id, input.firstName, input.lastName);
  }
}
