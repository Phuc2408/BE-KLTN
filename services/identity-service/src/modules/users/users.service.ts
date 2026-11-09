import { Injectable } from '@nestjs/common';
import type { AccountOrmEntity, AccountRole } from '../../database/entities/account.orm-entity';
import { UsersRepository } from './users.repository';

/** Snake case is the shape the existing frontend consumes; see contracts `User`. */
export interface PublicUser {
  id: string;
  first_name: string;
  last_name: string;
  email: string;
  role: AccountRole;
  authProvider?: 'local' | 'ftisu';
  academicRole?: 'student' | 'advisor';
  ftisuRoles?: string[];
}

@Injectable()
export class UsersService {
  constructor(private readonly repository: UsersRepository) {}

  profile(account: AccountOrmEntity): { success: true; message: string; data: PublicUser } {
    return { success: true, message: 'Profile retrieved', data: toPublicUser(account) };
  }

  async updateProfile(
    accountId: string,
    firstName: string,
    lastName: string,
  ): Promise<{ success: true; message: string; data: PublicUser }> {
    const account = await this.repository.updateProfile(
      accountId,
      firstName.trim(),
      lastName.trim(),
    );
    return { success: true, message: 'Profile updated', data: toPublicUser(account) };
  }
}

export function toPublicUser(account: AccountOrmEntity): PublicUser {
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
