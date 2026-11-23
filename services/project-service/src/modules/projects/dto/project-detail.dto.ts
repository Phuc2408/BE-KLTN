import type { ProjectRole } from '../interfaces/project.interface';

/** `ProjectDetail` in contracts/openapi.yaml: what the editor loads first. */
export class ProjectDetailDto {
  id!: string;
  title!: string;
  rootNodeId!: string;
  createdAt!: string;
  updatedAt!: string;
  mainNodeId?: string;
  currentUserRole?: ProjectRole;
  ownerName?: string;
  /** The latest successful build, when there is one. */
  pdfUrl?: string;
}
