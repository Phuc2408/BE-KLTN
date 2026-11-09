import { IsIn, IsOptional, IsString, MaxLength } from 'class-validator';
import type { AccountRole, AccountStatus } from '../../../database/entities/account.orm-entity';
import { Trim } from '../../../shared/validation';

export class ListAdminUsersQueryDto {
  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(200)
  search?: string;

  @IsOptional()
  @IsIn(['active', 'banned'])
  status?: AccountStatus;

  @IsOptional()
  @IsIn(['user', 'admin'])
  role?: AccountRole;
}
