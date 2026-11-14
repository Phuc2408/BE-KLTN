import { HttpStatus, Injectable } from '@nestjs/common';
import type { AccountOrmEntity } from '../../database/entities/account.orm-entity';
import { ApiException } from '../../shared/http/api-exception';
import type { UpdateProfileRequestDto } from './dto/update-profile-request.dto';
import type { UserDto } from './dto/user.dto';
import type { UserProfileResponseDto } from './dto/user-profile-response.dto';
import { UsersRepository } from './users.repository';
import { identityRolesOf } from '../auth/identity-user';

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
      input.firstName.trim() === account.firstName && input.lastName.trim() === account.lastName
        ? (account.identityFullName ?? `${account.firstName} ${account.lastName}`.trim())
        : `${input.firstName.trim()} ${input.lastName.trim()}`.trim(),
    );
    return { success: true, message: 'Profile updated', data: toUserDto(updated) };
  }
}

/**
 * Staff/Admin do not become students by omission. Local development identities
 * use the same explicit role vocabulary as the FTISU provider.
 */
export function academicRoleOf(account: AccountOrmEntity): 'student' | 'advisor' | undefined {
  const roles = identityRolesOf(account);
  return roles.includes('Lecturer') ? 'advisor' : roles.includes('Student') ? 'student' : undefined;
}

/** Shared with `FtisuService`, which returns the same profile for FTISU sessions. */
export function toUserDto(account: AccountOrmEntity): UserDto {
  return {
    id: account.id,
    first_name: account.firstName,
    last_name: account.lastName,
    email: account.email,
    role: account.role,
    full_name: account.identityFullName ?? `${account.firstName} ${account.lastName}`.trim(),
    roles: identityRolesOf(account),
    authProvider: account.authProvider,
    ...(academicRoleOf(account) ? { academicRole: academicRoleOf(account) } : {}),
    ...(account.authProvider === 'ftisu'
      ? {
          authProvider: 'ftisu' as const,
          ftisuRoles: account.ftisuRoles,
          academicRole: academicRoleOf(account),
        }
      : {}),
  };
}
