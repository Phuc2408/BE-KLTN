import { IsOptional, IsString, MaxLength } from 'class-validator';

export class RemindGroupRequestDto {
  /** Empty: a default reminder to finish and submit. */
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  note?: string;
}
