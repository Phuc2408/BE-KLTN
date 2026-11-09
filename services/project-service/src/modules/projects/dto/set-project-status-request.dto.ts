import { IsIn } from 'class-validator';
import type { ProjectStatus } from '../interfaces/project.interface';

export class SetProjectStatusRequestDto {
  @IsIn(['active', 'archived', 'trashed'])
  status!: ProjectStatus;
}
