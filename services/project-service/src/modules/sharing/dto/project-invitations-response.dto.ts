import type { ProjectInvitationDto } from './project-invitation.dto';

/** `ProjectInvitationsResponse` in contracts/openapi.yaml. */
export class ProjectInvitationsResponseDto {
  invitations!: ProjectInvitationDto[];
}
