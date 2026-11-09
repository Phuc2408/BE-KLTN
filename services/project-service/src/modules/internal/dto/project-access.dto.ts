import type { ProjectRole, ProjectStatus } from '../../projects/interfaces/project.interface';

/** `ProjectAccess` in contracts/internal/project-service.yaml. */
export class ProjectAccessDto {
  role!: ProjectRole;
  status!: ProjectStatus;
}
