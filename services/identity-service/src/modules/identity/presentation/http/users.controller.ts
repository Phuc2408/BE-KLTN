import { Body, Controller, Get, Patch, UseGuards } from '@nestjs/common';
import { IdentityService } from '../../application/identity.service';
import type { Account } from '../../domain/account';
import { AccessTokenGuard } from './access-token.guard';
import { CurrentAccount } from './current-account.decorator';
import { UpdateProfileRequestDto } from './auth.dto';

@Controller('users')
@UseGuards(AccessTokenGuard)
export class UsersController {
  constructor(private readonly identityService: IdentityService) {}

  @Get('profile')
  profile(@CurrentAccount() account: Account): unknown {
    return this.identityService.profile(account);
  }

  @Patch('profile')
  async updateProfile(
    @CurrentAccount() account: Account,
    @Body() input: UpdateProfileRequestDto,
  ): Promise<unknown> {
    return this.identityService.updateProfile(account.id, input.firstName, input.lastName);
  }
}
