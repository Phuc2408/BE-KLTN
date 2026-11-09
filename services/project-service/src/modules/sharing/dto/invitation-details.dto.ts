import type { EditableRole } from '../../projects/interfaces/project.interface';
import type { InvitationStatus } from '../sharing.repository';

/** `InvitationDetails` in contracts/openapi.yaml: shown before the user signs in. */
export class InvitationDetailsDto {
  projectId!: string;
  projectTitle!: string;
  inviterName!: string;
  email!: string;
  role!: EditableRole;
  status!: InvitationStatus;
  expiresAt!: string;
}
