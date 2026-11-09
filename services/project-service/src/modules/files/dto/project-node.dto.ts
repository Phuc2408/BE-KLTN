import type { NodeType } from '../files.repository';

/** `ProjectNode` in contracts/openapi.yaml: one entry of the project tree. */
export class ProjectNodeDto {
  id!: string;
  name!: string;
  type!: NodeType;
  /** Empty for the root node. */
  parentId!: string;
  content?: string;
  path?: string;
  url?: string;
  assetUrl?: string;
}
