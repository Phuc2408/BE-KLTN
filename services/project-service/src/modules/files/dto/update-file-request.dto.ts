import { IsInt, IsOptional, IsString, Min } from 'class-validator';

export class UpdateFileRequestDto {
  @IsString()
  content!: string;

  /** Revision the edit was based on; a mismatch answers 409 instead of overwriting. */
  @IsOptional()
  @IsInt()
  @Min(0)
  baseRevision?: number;
}
