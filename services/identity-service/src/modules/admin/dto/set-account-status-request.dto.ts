import { IsIn, IsISO8601, IsOptional, IsString, MaxLength } from 'class-validator';
import type { AccountStatus } from '../../../database/entities/account.orm-entity';
import { Trim } from '../../../shared/validation';

export class SetAccountStatusRequestDto {
  @IsIn(['active', 'banned'])
  status!: AccountStatus;

  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(500)
  reason?: string;

  @IsOptional()
  @IsISO8601()
  bannedUntil?: string;
}
