import { Injectable } from '@nestjs/common';
import type { AccountOrmEntity } from '../../database/entities/account.orm-entity';
import type { UserDto } from './dto/user.dto';
import type { UserProfileResponseDto } from './dto/user-profile-response.dto';
import { UsersRepository } from './users.repository';

@Injectable()
export class UsersService {
  constructor(private readonly repository: UsersRepository) {}

  profile(account: AccountOrmEntity): UserProfileResponseDto {
    return { success: true, message: 'Profile retrieved', data: toUserDto(account) };
  }

  async updateProfile(
    accountId: string,
    firstName: string,
    lastName: string,
  ): Promise<UserProfileResponseDto> {
    const account = await this.repository.updateProfile(
      accountId,
      firstName.trim(),
      lastName.trim(),
    );
    return { success: true, message: 'Profile updated', data: toUserDto(account) };
  }
}

/** Shared with `FtisuService`, which returns the same profile for FTISU sessions. */
export function toUserDto(account: AccountOrmEntity): UserDto {
  return {
    id: account.id,
    first_name: account.firstName,
    last_name: account.lastName,
    email: account.email,
    role: account.role,
    ...(account.authProvider === 'ftisu' ? {
      authProvider: 'ftisu' as const,
      ftisuRoles: account.ftisuRoles,
      academicRole: account.ftisuRoles.includes('Lecturer') ? 'advisor' as const : 'student' as const,
    } : {}),
  };
}
