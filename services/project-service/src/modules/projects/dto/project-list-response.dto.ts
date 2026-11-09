import type { ProjectSummaryDto } from './project-summary.dto';

/** `ProjectListResponse` in contracts/openapi.yaml. */
export class ProjectListResponseDto {
  projects!: ProjectSummaryDto[];
}
