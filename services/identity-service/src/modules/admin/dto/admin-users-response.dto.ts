import type { AdminUserDto } from './admin-user.dto';

/** `AdminUsersResponse` in contracts/openapi.yaml. */
export class AdminUsersResponseDto {
  users!: AdminUserDto[];
}
