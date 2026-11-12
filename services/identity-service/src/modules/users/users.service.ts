import { HttpStatus, Injectable } from '@nestjs/common';
import type { AccountOrmEntity } from '../../database/entities/account.orm-entity';
import { ApiException } from '../../shared/http/api-exception';
import type { UpdateProfileRequestDto } from './dto/update-profile-request.dto';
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
    account: AccountOrmEntity,
    input: UpdateProfileRequestDto,
  ): Promise<UserProfileResponseDto> {
    // FTISU owns the names of the accounts it manages and overwrites them on sign-in.
    if (account.authProvider === 'ftisu') {
      throw new ApiException(
        'FTISU_PROFILE_MANAGED',
        'Thông tin tài khoản này được quản lý tại FTISU LMS.',
        HttpStatus.CONFLICT,
      );
    }
    const updated = await this.repository.updateProfile(
      account.id,
      input.firstName.trim(),
      input.lastName.trim(),
    );
    return { success: true, message: 'Profile updated', data: toUserDto(updated) };
  }
}

/**
 * Lecturers in FTISU advise and every other FTISU account studies. Local
 * accounts have no academic role, so among them only admins run conferences.
 */
export function academicRoleOf(account: AccountOrmEntity): 'student' | 'advisor' | undefined {
  if (account.authProvider !== 'ftisu') return undefined;
  return account.ftisuRoles.includes('Lecturer') ? 'advisor' : 'student';
}

/** Shared with `FtisuService`, which returns the same profile for FTISU sessions. */
export function toUserDto(account: AccountOrmEntity): UserDto {
  return {
    id: account.id,
    first_name: account.firstName,
    last_name: account.lastName,
    email: account.email,
    role: account.role,
    ...(account.authProvider === 'ftisu'
      ? {
          authProvider: 'ftisu' as const,
          ftisuRoles: account.ftisuRoles,
          academicRole: academicRoleOf(account),
        }
      : {}),
  };
}
