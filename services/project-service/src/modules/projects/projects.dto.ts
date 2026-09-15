import { Transform } from 'class-transformer';
import { IsIn, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
import type { ProjectStatus } from './projects.repository';

const trim = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim() : value;

export class ListProjectsQueryDto {
  @IsOptional()
  @IsIn(['all', 'shared', 'archived', 'trashed'])
  view: 'all' | 'shared' | 'archived' | 'trashed' = 'all';

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(200)
  search?: string;
}

export class CreateProjectRequestDto {
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(160)
  name!: string;
}

export class RenameProjectRequestDto {
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(160)
  title!: string;
}

export class SetMainEntryRequestDto {
  @IsString()
  nodeId!: string;
}

export class SetProjectStatusRequestDto {
  @IsIn(['active', 'archived', 'trashed'])
  status!: ProjectStatus;
}
