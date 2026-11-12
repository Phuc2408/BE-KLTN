import { IsIn, IsOptional, IsString, MaxLength } from 'class-validator';
import type { ReviewDecision } from '../conference.types';

export class ReviewPaperRequestDto {
  @IsIn(['changes_requested', 'approved'])
  decision!: ReviewDecision;

  @IsOptional()
  @IsString()
  @MaxLength(4000)
  note?: string;
}
