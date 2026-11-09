import { IsIn, IsISO8601, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';

export class CompileResultRequestDto {
  @IsUUID()
  jobId!: string;

  @IsIn(['succeeded', 'failed'])
  status!: 'succeeded' | 'failed';

  @IsISO8601({ strict: true })
  finishedAt!: string;

  @IsOptional()
  @IsString()
  @MaxLength(4000)
  error?: string;
}
