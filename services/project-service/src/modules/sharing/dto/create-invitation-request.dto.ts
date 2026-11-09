import { IsEmail, IsIn, MaxLength } from 'class-validator';
import { NormalizeEmail } from '../../../shared/validation';
import type { EditableRole } from '../../projects/interfaces/project.interface';

export class CreateInvitationRequestDto {
  @NormalizeEmail()
  @IsEmail()
  @MaxLength(254)
  email!: string;

  @IsIn(['editor', 'viewer'])
  role!: EditableRole;
}
