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
  contentType: string | null;
}

export interface CompileSourceNode {
  id: string;
  type: 'file' | 'asset';
  content: string | null;
  path: string;
}

/** A node of a downloaded copy: folders come along so that empty ones survive. */
export interface ArchiveNode {
  id: string;
  type: 'folder' | 'file' | 'asset';
  content: string | null;
  path: string;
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
      `SELECT id, name, type, content, revision, content_type AS "contentType"
       FROM project_nodes WHERE project_id = $1 AND id = $2`,
      [projectId, nodeId],
    );
    return row ?? null;
  }

  /**
   * Returns the new node id, or `null` when a sibling already uses the name.
   * Files start empty; assets carry a media type and keep their bytes in storage.
   */
  async createNode(
    projectId: string,
    parentId: string,
    name: string,
    type: 'file' | 'folder' | 'asset',
    contentType: string | null = null,
  ): Promise<string | null> {
    return withNameConflict(async () => {
      const [row] = await this.dataSource.query<{ id: string }[]>(
        `WITH ${TOUCH_PROJECT}
         INSERT INTO project_nodes (project_id, parent_id, name, type, content, content_type)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING id`,
        [projectId, parentId, name, type, type === 'file' ? '' : null, contentType],
      );
      return row.id;
    });
  }

  /**
   * Returns `false` when a sibling already uses the name. Renaming the main
   * entry to something other than a .tex file clears it, as deleting it does.
   */
  async renameNode(projectId: string, nodeId: string, name: string): Promise<boolean> {
    const renamed = await withNameConflict(async () => {
      await this.dataSource.query(
        `WITH touched AS (
           UPDATE projects
           SET updated_at = now(),
               main_node_id = CASE
                 WHEN main_node_id = $2 AND lower($3) NOT LIKE '%.tex' THEN NULL
                 ELSE main_node_id
               END
           WHERE id = $1
         )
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

  /** Ids of the assets at or below a node, whose stored bytes a delete must remove. */
  async assetIdsUnder(projectId: string, nodeId: string): Promise<string[]> {
    const rows = await this.dataSource.query<{ id: string }[]>(
      `WITH RECURSIVE subtree AS (
         SELECT id, type FROM project_nodes WHERE project_id = $1 AND id = $2
         UNION ALL
         SELECT child.id, child.type FROM project_nodes child JOIN subtree ON child.parent_id = subtree.id
       )
       SELECT id FROM subtree WHERE type = 'asset'`,
      [projectId, nodeId],
    );
    return rows.map((row) => row.id);
  }

  /** Every text file and asset of a project with its path from the root, for compiling. */
  listCompileSource(projectId: string): Promise<CompileSourceNode[]> {
    return this.listByPath<CompileSourceNode>(projectId, ['file', 'asset']);
  }

  /** Every folder, text file and asset of a project with its path from the root, for a ZIP. */
  listArchive(projectId: string): Promise<ArchiveNode[]> {
    return this.listByPath<ArchiveNode>(projectId, ['folder', 'file', 'asset']);
  }

  private listByPath<T>(projectId: string, types: NodeType[]): Promise<T[]> {
    return this.dataSource.query<T[]>(
      `WITH RECURSIVE tree AS (
         SELECT id, type, content, NULL::text AS path
         FROM project_nodes WHERE project_id = $1 AND parent_id IS NULL
         UNION ALL
         SELECT child.id, child.type, child.content,
                CASE WHEN tree.path IS NULL THEN child.name ELSE tree.path || '/' || child.name END
         FROM project_nodes child JOIN tree ON child.parent_id = tree.id
       )
       SELECT id, type, content, path FROM tree WHERE type = ANY($2::text[]) ORDER BY path`,
      [projectId, types],
    );
  }

  /** Path from the project root, e.g. `images/figure.png`; used by \includegraphics. */
  async nodePath(nodeId: string): Promise<string> {
    const [row] = await this.dataSource.query<{ path: string }[]>(
      `WITH RECURSIVE ancestors AS (
         SELECT id, parent_id, name, 0 AS depth FROM project_nodes WHERE id = $1
         UNION ALL
         SELECT parent.id, parent.parent_id, parent.name, ancestors.depth + 1
         FROM project_nodes parent JOIN ancestors ON parent.id = ancestors.parent_id
       )
       SELECT string_agg(name, '/' ORDER BY depth DESC) AS path
       FROM ancestors WHERE parent_id IS NOT NULL`,
      [nodeId],
    );
    return row.path;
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
