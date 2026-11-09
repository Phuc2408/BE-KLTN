import { IsIn, IsOptional, IsString, MaxLength } from 'class-validator';
import { Trim } from '../../../shared/validation';

export class ListProjectsQueryDto {
  @IsOptional()
  @IsIn(['all', 'shared', 'archived', 'trashed'])
  view: 'all' | 'shared' | 'archived' | 'trashed' = 'all';

  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(200)
  search?: string;
}
