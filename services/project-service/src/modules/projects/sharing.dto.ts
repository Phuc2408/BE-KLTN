import { Transform } from 'class-transformer';
import { IsEmail, IsIn, MaxLength } from 'class-validator';

export type EditableRole = 'editor' | 'viewer';

export class CreateInvitationRequestDto {
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim().toLowerCase() : value,
  )
  @IsEmail()
  @MaxLength(254)
  email!: string;

  @IsIn(['editor', 'viewer'])
  role!: EditableRole;
}

export class UpdateMemberRoleRequestDto {
  @IsIn(['editor', 'viewer'])
  role!: EditableRole;
}
