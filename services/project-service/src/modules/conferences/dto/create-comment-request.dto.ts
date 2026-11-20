import { Type } from 'class-transformer';
import {
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

/** Multipart fields next to the `images` files, so numbers arrive as text. */
export class CreateCommentRequestDto {
  @IsOptional()
  @IsUUID()
  parentId?: string;

  @IsString()
  versionId!: string;

  /** 1-based. */
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page!: number;

  /** Pin position as a fraction of the page width. */
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(1)
  x!: number;

  /** Pin position as a fraction of the page height. */
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(1)
  y!: number;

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
