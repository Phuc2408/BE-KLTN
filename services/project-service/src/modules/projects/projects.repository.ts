import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { DataSource, type EntityManager } from 'typeorm';
import type { AuthenticatedUser } from '../../shared/auth/current-user.decorator';

export type ProjectRole = 'owner' | 'editor' | 'viewer';
export type ProjectStatus = 'active' | 'archived' | 'trashed';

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

export interface CompileResult {
  jobId: string;
  status: 'succeeded' | 'failed';
  finishedAt: string;
  error?: string;
}

export interface ProjectFilter {
  status?: ProjectStatus;
  sharedOnly: boolean;
  search?: string;
}

export interface NodeRow {
  id: string;
  name: string;
  type: 'project' | 'folder' | 'file' | 'asset';
}

const PROJECT_COLUMNS = `
  p.id, p.title, p.status, root.id AS "rootNodeId", p.main_node_id AS "mainNodeId",
  p.created_at AS "createdAt", p.updated_at AS "updatedAt", m.role, owner.name AS "ownerName",
  p.last_pdf_job_id AS "lastPdfJobId", p.last_compile_error AS "lastCompileError"`;

const PROJECT_FROM = `
  FROM projects p
  JOIN project_members m ON m.project_id = p.id AND m.user_id = $1
  JOIN project_members owner ON owner.project_id = p.id AND owner.role = 'owner'
  JOIN project_nodes root ON root.project_id = p.id AND root.parent_id IS NULL`;

@Injectable()
export class ProjectsRepository {
  constructor(private readonly dataSource: DataSource) {}

  listForMember(userId: string, filter: ProjectFilter): Promise<ProjectRow[]> {
    const conditions: string[] = [];
    const parameters: unknown[] = [userId];
    if (filter.status) {
      parameters.push(filter.status);
      conditions.push(`p.status = $${parameters.length}`);
    }
    if (filter.sharedOnly) {
      conditions.push(`m.role <> 'owner'`);
    }
    if (filter.search) {
      parameters.push(`%${filter.search.replace(/[\\%_]/g, '\\$&')}%`);
      conditions.push(`p.title ILIKE $${parameters.length}`);
    }
    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    return this.dataSource.query<ProjectRow[]>(
      `SELECT ${PROJECT_COLUMNS} ${PROJECT_FROM} ${where} ORDER BY p.updated_at DESC`,
      parameters,
    );
  }

  async findForMember(projectId: string, userId: string): Promise<ProjectRow | null> {
    const [row] = await this.dataSource.query<ProjectRow[]>(
      `SELECT ${PROJECT_COLUMNS} ${PROJECT_FROM} WHERE p.id = $2`,
      [userId, projectId],
    );
    return row ?? null;
  }

  /** Creates the project, its owner membership, the root node, and a main file. */
  create(owner: AuthenticatedUser, title: string, mainContent: string): Promise<string> {
    return this.dataSource.transaction(async (manager) => {
      const [project] = await manager.query<{ id: string }[]>(
        'INSERT INTO projects (title) VALUES ($1) RETURNING id',
        [title],
      );
      await addOwner(manager, project.id, owner);
      const [root] = await manager.query<{ id: string }[]>(
        `INSERT INTO project_nodes (project_id, name, type) VALUES ($1, $2, 'project') RETURNING id`,
        [project.id, title],
      );
      const [main] = await manager.query<{ id: string }[]>(
        `INSERT INTO project_nodes (project_id, parent_id, name, type, content)
         VALUES ($1, $2, 'main.tex', 'file', $3) RETURNING id`,
        [project.id, root.id, mainContent],
      );
      await manager.query('UPDATE projects SET main_node_id = $2 WHERE id = $1', [
        project.id,
        main.id,
      ]);
      return project.id;
    });
  }

  /**
   * Copies the project and its whole tree; the caller becomes the only member.
   * Returns the asset ids whose stored bytes must be copied to the new nodes.
   */
  clone(
    sourceId: string,
    owner: AuthenticatedUser,
    title: string,
    mainNodeId: string | null,
  ): Promise<{ projectId: string; assetCopies: { from: string; to: string }[] }> {
    return this.dataSource.transaction(async (manager) => {
      const [project] = await manager.query<{ id: string }[]>(
        'INSERT INTO projects (title) VALUES ($1) RETURNING id',
        [title],
      );
      await addOwner(manager, project.id, owner);

      const nodes = await manager.query<{ id: string; parentId: string | null; type: string }[]>(
        'SELECT id, parent_id AS "parentId", type FROM project_nodes WHERE project_id = $1',
        [sourceId],
      );
      const newIds = new Map(nodes.map((node) => [node.id, randomUUID()]));
      // Foreign keys are checked at the end of the statement, so parents and
      // children can be inserted together in any order.
      await manager.query(
        `INSERT INTO project_nodes (id, project_id, parent_id, name, type, content, content_type)
         SELECT copy.new_id, $1, copy.new_parent_id, source.name, source.type, source.content,
                source.content_type
         FROM unnest($2::uuid[], $3::uuid[], $4::uuid[]) AS copy(old_id, new_id, new_parent_id)
         JOIN project_nodes source ON source.id = copy.old_id`,
        [
          project.id,
          nodes.map((node) => node.id),
          nodes.map((node) => newIds.get(node.id)),
          nodes.map((node) => (node.parentId ? newIds.get(node.parentId) : null)),
        ],
      );
      await manager.query(
        `UPDATE project_nodes SET name = $2 WHERE project_id = $1 AND parent_id IS NULL`,
        [project.id, title],
      );
      if (mainNodeId) {
        await manager.query('UPDATE projects SET main_node_id = $2 WHERE id = $1', [
          project.id,
          newIds.get(mainNodeId),
        ]);
      }
      const assetCopies = nodes
        .filter((node) => node.type === 'asset')
        .map((node) => ({ from: node.id, to: newIds.get(node.id)! }));
      return { projectId: project.id, assetCopies };
    });
  }

  /** The main entry of a project, whoever asks; `null` when the project does not exist. */
  async findMainNodeId(projectId: string): Promise<{ mainNodeId: string | null } | null> {
    const [row] = await this.dataSource.query<{ mainNodeId: string | null }[]>(
      'SELECT main_node_id AS "mainNodeId" FROM projects WHERE id = $1',
      [projectId],
    );
    return row ?? null;
  }

  /**
   * Records a finished compile unless a newer one is already stored, so late or
   * repeated reports cannot overwrite a newer build. Returns `false` when the
   * project does not exist.
   */
  async recordCompileResult(projectId: string, result: CompileResult): Promise<boolean> {
    const [row] = await this.dataSource.query<{ found: boolean }[]>(
      `WITH recorded AS (
         UPDATE projects
         SET last_compile_job_id = $2::uuid,
             last_compiled_at = $3::timestamptz,
             last_compile_error = CASE WHEN $4::text = 'failed' THEN $5::text END,
             last_pdf_job_id = CASE WHEN $4::text = 'succeeded' THEN $2::uuid ELSE last_pdf_job_id END
         WHERE id = $1 AND (last_compiled_at IS NULL OR last_compiled_at < $3::timestamptz)
       )
       SELECT EXISTS (SELECT 1 FROM projects WHERE id = $1) AS found`,
      [projectId, result.jobId, result.finishedAt, result.status, result.error ?? ''],
    );
    return row.found;
  }

  async assetIds(projectId: string): Promise<string[]> {
    const rows = await this.dataSource.query<{ id: string }[]>(
      `SELECT id FROM project_nodes WHERE project_id = $1 AND type = 'asset'`,
      [projectId],
    );
    return rows.map((row) => row.id);
  }

  async delete(projectId: string): Promise<void> {
    await this.dataSource.query('DELETE FROM projects WHERE id = $1', [projectId]);
  }

  /** The root node carries the project title as its name. */
  async rename(projectId: string, title: string): Promise<void> {
    await this.dataSource.transaction(async (manager) => {
      await manager.query('UPDATE projects SET title = $2, updated_at = now() WHERE id = $1', [
        projectId,
        title,
      ]);
      await manager.query(
        'UPDATE project_nodes SET name = $2 WHERE project_id = $1 AND parent_id IS NULL',
        [projectId, title],
      );
    });
  }

  async setStatus(projectId: string, status: ProjectStatus): Promise<void> {
    await this.dataSource.query(
      'UPDATE projects SET status = $2, updated_at = now() WHERE id = $1',
      [projectId, status],
    );
  }

  async findNode(projectId: string, nodeId: string): Promise<NodeRow | null> {
    const [row] = await this.dataSource.query<NodeRow[]>(
      'SELECT id, name, type FROM project_nodes WHERE project_id = $1 AND id = $2',
      [projectId, nodeId],
    );
    return row ?? null;
  }

  async setMainNode(projectId: string, nodeId: string): Promise<void> {
    await this.dataSource.query(
      'UPDATE projects SET main_node_id = $2, updated_at = now() WHERE id = $1',
      [projectId, nodeId],
    );
  }
}

async function addOwner(
  manager: EntityManager,
  projectId: string,
  owner: AuthenticatedUser,
): Promise<void> {
  await manager.query(
    `INSERT INTO project_members (project_id, user_id, role, name, email)
     VALUES ($1, $2, 'owner', $3, $4)`,
    [projectId, owner.id, owner.name, owner.email],
  );
}
