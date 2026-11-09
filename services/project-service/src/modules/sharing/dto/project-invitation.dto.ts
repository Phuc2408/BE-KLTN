import type { EditableRole } from '../../projects/interfaces/project.interface';
import type { InvitationStatus } from '../sharing.repository';

/** `ProjectInvitation` in contracts/openapi.yaml. */
export class ProjectInvitationDto {
  id!: string;
  email!: string;
  role!: EditableRole;
  status!: InvitationStatus;
  invitedByName!: string;
  createdAt!: string;
  expiresAt!: string;
  /** Only in the answer that creates the invitation: the token is stored hashed. */
  inviteUrl?: string;
}
