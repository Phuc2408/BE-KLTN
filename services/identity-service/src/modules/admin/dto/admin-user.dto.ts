import type { AccountRole, AccountStatus } from '../../../database/entities/account.orm-entity';

/** `AdminUser` in contracts/openapi.yaml. Timestamps are ISO 8601 strings. */
export class AdminUserDto {
  id!: string;
  firstName!: string;
  lastName!: string;
  email!: string;
  role!: AccountRole;
  status!: AccountStatus;
  createdAt!: string;
  lastLoginAt?: string;
  bannedAt?: string;
  bannedUntil?: string;
  banReason?: string;
}
