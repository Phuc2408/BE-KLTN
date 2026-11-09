import type { ProjectRole, ProjectStatus } from '../interfaces/project.interface';

/** `ProjectSummary` in contracts/openapi.yaml: one project card on the dashboard. */
export class ProjectSummaryDto {
  id!: string;
  title!: string;
  /** ISO 8601 time of the last change to the project or its files. */
  lastModified!: string;
  status?: ProjectStatus;
  access?: 'owner' | 'shared';
  role?: ProjectRole;
  /** Present only on projects someone else owns. */
  ownerName?: string;
  pdfUrl?: string;
}
