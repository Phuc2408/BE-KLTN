import { IsString, MaxLength, MinLength } from 'class-validator';
import { Trim } from '../../../shared/validation';

export class RenameProjectRequestDto {
  @Trim()
  @IsString()
  @MinLength(1)
  @MaxLength(160)
  title!: string;
}
