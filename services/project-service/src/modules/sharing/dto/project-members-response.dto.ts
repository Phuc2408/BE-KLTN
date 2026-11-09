import type { ProjectRole } from '../../projects/interfaces/project.interface';
import type { ProjectMemberDto } from './project-member.dto';

/** `ProjectMembersResponse` in contracts/openapi.yaml. */
export class ProjectMembersResponseDto {
  currentUserRole!: ProjectRole;
  members!: ProjectMemberDto[];
}
