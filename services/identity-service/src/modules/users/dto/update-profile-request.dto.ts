import { IsString, MaxLength, MinLength } from 'class-validator';
import { Trim } from '../../../shared/validation';

export class UpdateProfileRequestDto {
  @Trim()
  @IsString()
  @MinLength(1)
  @MaxLength(60)
  firstName!: string;

  @Trim()
  @IsString()
  @MinLength(1)
  @MaxLength(60)
  lastName!: string;
}
