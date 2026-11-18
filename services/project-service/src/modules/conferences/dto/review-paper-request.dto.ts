import { IsIn, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import type { ReviewDecision } from '../conference.types';

export class ReviewPaperRequestDto {
  @IsUUID()
  versionId!: string;

  @IsIn(['changes_requested', 'approved'])
  decision!: ReviewDecision;

  @IsOptional()
  @IsString()
  @MaxLength(4000)
  note?: string;
}
