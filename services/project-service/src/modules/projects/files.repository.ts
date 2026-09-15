import { Injectable } from '@nestjs/common';
import { DataSource, QueryFailedError } from 'typeorm';

export type NodeType = 'project' | 'folder' | 'file' | 'asset';

export interface TreeNode {
  id: string;
  name: string;
  type: NodeType;
  /** Empty for the root node, as the contract requires. */
  parentId: string;
}

export interface FileRow {
  id: string;
  name: string;
  type: NodeType;
  content: string | null;
  revision: number;
}

/** Every tree change also bumps the project's last-modified time. */
const TOUCH_PROJECT = 'touched AS (UPDATE projects SET updated_at = now() WHERE id = $1)';

@Injectable()
export class FilesRepository {
  constructor(private readonly dataSource: DataSource) {}

  listNodes(projectId: string): Promise<TreeNode[]> {
    return this.dataSource.query<TreeNode[]>(
      `SELECT id, name, type, COALESCE(parent_id::text, '') AS "parentId"
       FROM project_nodes WHERE project_id = $1 ORDER BY name`,
      [projectId],
    );
  }

  async findNode(projectId: string, nodeId: string): Promise<FileRow | null> {
    const [row] = await this.dataSource.query<FileRow[]>(
      `SELECT id, name, type, content, revision
       FROM project_nodes WHERE project_id = $1 AND id = $2`,
      [projectId, nodeId],
    );
    return row ?? null;
  }

  /** Returns the new node id, or `null` when a sibling already uses the name. */
  async createNode(
    projectId: string,
    parentId: string,
    name: string,
    type: 'file' | 'folder',
  ): Promise<string | null> {
    return withNameConflict(async () => {
      const [row] = await this.dataSource.query<{ id: string }[]>(
        `WITH ${TOUCH_PROJECT}
         INSERT INTO project_nodes (project_id, parent_id, name, type, content)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING id`,
        [projectId, parentId, name, type, type === 'file' ? '' : null],
      );
      return row.id;
    });
  }

  /** Returns `false` when a sibling already uses the name. */
  async renameNode(projectId: string, nodeId: string, name: string): Promise<boolean> {
    const renamed = await withNameConflict(async () => {
      await this.dataSource.query(
        `WITH ${TOUCH_PROJECT}
         UPDATE project_nodes SET name = $3, updated_at = now()
         WHERE project_id = $1 AND id = $2`,
        [projectId, nodeId, name],
      );
      return true;
    });
    return renamed ?? false;
  }

  /** Children are removed by the cascading foreign key. */
  async deleteNode(projectId: string, nodeId: string): Promise<void> {
    await this.dataSource.query(
      `WITH ${TOUCH_PROJECT}
       DELETE FROM project_nodes WHERE project_id = $1 AND id = $2`,
      [projectId, nodeId],
    );
  }

  /**
   * Saves the content when `baseRevision` is absent or still current.
   * Returns `false` when the file changed since that revision.
   */
  async updateFile(
    projectId: string,
    nodeId: string,
    content: string,
    baseRevision: number | undefined,
  ): Promise<boolean> {
    const [row] = await this.dataSource.query<{ saved: number }[]>(
      `WITH saved AS (
         UPDATE project_nodes
         SET content = $3, revision = revision + 1, updated_at = now()
         WHERE project_id = $1 AND id = $2 AND ($4::int IS NULL OR revision = $4)
         RETURNING id
       ), touched AS (
         UPDATE projects SET updated_at = now()
         WHERE id = $1 AND EXISTS (SELECT 1 FROM saved)
       )
       SELECT count(*)::int AS saved FROM saved`,
      [projectId, nodeId, content, baseRevision ?? null],
    );
    return row.saved > 0;
  }
}

/** Runs a write and maps the sibling-name unique index violation to `null`. */
async function withNameConflict<T>(write: () => Promise<T>): Promise<T | null> {
  try {
    return await write();
  } catch (error) {
    const driverError: unknown = error instanceof QueryFailedError ? error.driverError : undefined;
    if ((driverError as { constraint?: string })?.constraint === 'uq_project_nodes_sibling_name') {
      return null;
    }
    throw error;
  }
}
