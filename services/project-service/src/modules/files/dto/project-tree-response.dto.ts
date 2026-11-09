import type { ProjectNodeDto } from './project-node.dto';

/** `ProjectTreeResponse` in contracts/openapi.yaml. */
export class ProjectTreeResponseDto {
  nodes!: ProjectNodeDto[];
}
