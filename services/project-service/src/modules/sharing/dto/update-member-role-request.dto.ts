import { IsIn } from 'class-validator';
import type { EditableRole } from '../../projects/interfaces/project.interface';

export class UpdateMemberRoleRequestDto {
  @IsIn(['editor', 'viewer'])
  role!: EditableRole;
}
