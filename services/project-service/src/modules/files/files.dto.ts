import { Transform } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';

const trim = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim() : value;

/** One path segment: no separators, and not `.` or `..`. */
export const NODE_NAME = /^(?!\.{1,2}$)[^/\\]+$/;
const NODE_NAME_MESSAGE = 'name must not contain / or \\ and must not be . or ..';

export class CreateNodeRequestDto {
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(255)
  @Matches(NODE_NAME, { message: NODE_NAME_MESSAGE })
  name!: string;

  @IsIn(['file', 'folder'])
  type!: 'file' | 'folder';

  @IsOptional()
  @IsString()
  parentId?: string;
}

export class RenameNodeRequestDto {
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(255)
  @Matches(NODE_NAME, { message: NODE_NAME_MESSAGE })
  newName!: string;
}

export class UpdateFileRequestDto {
  @IsString()
  content!: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  baseRevision?: number;
}
