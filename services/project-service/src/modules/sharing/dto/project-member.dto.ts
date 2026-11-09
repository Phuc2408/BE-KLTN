import type { ProjectRole } from '../../projects/interfaces/project.interface';

/** `ProjectMember` in contracts/openapi.yaml. */
export class ProjectMemberDto {
  /** A member is identified by their account id within the project. */
  id!: string;
  userId!: string;
  name!: string;
  email!: string;
  role!: ProjectRole;
  joinedAt!: string;
}
