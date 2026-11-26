import { Type } from 'class-transformer';
import {
  IsInt,
  IsIn,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';

/** Multipart fields next to the `images` files, so numbers arrive as text. */
export class CreateCommentRequestDto {
  @IsOptional()
  @IsUUID()
  parentId?: string;

  /** Omitted means the existing page annotation API. Replies inherit their parent. */
  @IsOptional()
  @IsIn(['page', 'paper'])
  scope?: 'page' | 'paper';

  @IsString()
  versionId!: string;

  /** 1-based. */
  @ValidateIf((input: CreateCommentRequestDto) => !input.parentId && input.scope !== 'paper')
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  /** Pin position as a fraction of the page width. */
  @ValidateIf((input: CreateCommentRequestDto) => !input.parentId && input.scope !== 'paper')
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(1)
  x?: number;

  /** Pin position as a fraction of the page height. */
  @ValidateIf((input: CreateCommentRequestDto) => !input.parentId && input.scope !== 'paper')
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(1)
  y?: number;

  @IsOptional()
  @IsString()
  @MaxLength(4000)
  text?: string;

  /** JSON text selection, with normalized page rectangles, for a root comment. */
  @IsOptional()
  @IsString()
  @MaxLength(20000)
  selection?: string;
}
