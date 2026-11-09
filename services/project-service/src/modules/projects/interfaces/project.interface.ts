export type ProjectRole = 'owner' | 'editor' | 'viewer';
export type ProjectStatus = 'active' | 'archived' | 'trashed';

/** The roles an owner can grant; ownership itself is never shared. */
export type EditableRole = Exclude<ProjectRole, 'owner'>;

/** A project as seen by one member, with that member's role. */
export interface ProjectRow {
  id: string;
  title: string;
  status: ProjectStatus;
  rootNodeId: string;
  mainNodeId: string | null;
  createdAt: Date;
  updatedAt: Date;
  role: ProjectRole;
  ownerName: string;
  /** Newest job that produced a PDF; kept when a later build fails. */
  lastPdfJobId: string | null;
  /** Error of the newest finished job, or null when it succeeded. */
  lastCompileError: string | null;
}
