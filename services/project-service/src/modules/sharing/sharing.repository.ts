import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import type { AuthenticatedUser } from '../../shared/auth/current-user.decorator';
import type { ProjectRole } from '../projects/projects.repository';
import type { EditableRole } from './sharing.dto';

export interface MemberRow {
  userId: string;
  name: string;
  email: string;
  role: ProjectRole;
  joinedAt: Date;
}

export type InvitationStatus = 'pending' | 'accepted' | 'declined' | 'expired' | 'revoked';

export interface InvitationRow {
  id: string;
  projectId: string;
  projectTitle: string;
  email: string;
  role: EditableRole;
  status: InvitationStatus;
  invitedByName: string;
  createdAt: Date;
  expiresAt: Date;
}

export interface NewInvitation {
  projectId: string;
  email: string;
  role: EditableRole;
  tokenHash: string;
  invitedBy: AuthenticatedUser;
  expiresAt: Date;
}

/** "expired" is derived: a pending invitation past its deadline. */
const INVITATION_COLUMNS = `
  i.id, i.project_id AS "projectId", p.title AS "projectTitle", i.email, i.role,
  CASE WHEN i.status = 'pending' AND i.expires_at <= now() THEN 'expired' ELSE i.status END AS status,
  i.invited_by_name AS "invitedByName", i.created_at AS "createdAt", i.expires_at AS "expiresAt"`;

@Injectable()
export class SharingRepository {
  constructor(private readonly dataSource: DataSource) {}

  /** The owner first, then everyone else in the order they joined. */
  listMembers(projectId: string): Promise<MemberRow[]> {
    return this.dataSource.query<MemberRow[]>(
      `SELECT user_id AS "userId", name, email, role, created_at AS "joinedAt"
       FROM project_members WHERE project_id = $1
       ORDER BY role <> 'owner', created_at`,
      [projectId],
    );
  }

  async findMember(projectId: string, userId: string): Promise<MemberRow | null> {
    const [row] = await this.dataSource.query<MemberRow[]>(
      `SELECT user_id AS "userId", name, email, role, created_at AS "joinedAt"
       FROM project_members WHERE project_id = $1 AND user_id = $2`,
      [projectId, userId],
    );
    return row ?? null;
  }

  async setMemberRole(projectId: string, userId: string, role: EditableRole): Promise<void> {
    await this.dataSource.query(
      'UPDATE project_members SET role = $3 WHERE project_id = $1 AND user_id = $2',
      [projectId, userId, role],
    );
  }

  async removeMember(projectId: string, userId: string): Promise<void> {
    await this.dataSource.query(
      'DELETE FROM project_members WHERE project_id = $1 AND user_id = $2',
      [projectId, userId],
    );
  }

  async hasMemberWithEmail(projectId: string, email: string): Promise<boolean> {
    const [row] = await this.dataSource.query<{ exists: boolean }[]>(
      'SELECT EXISTS (SELECT 1 FROM project_members WHERE project_id = $1 AND email = $2) AS exists',
      [projectId, email],
    );
    return row.exists;
  }

  listInvitations(projectId: string): Promise<InvitationRow[]> {
    return this.dataSource.query<InvitationRow[]>(
      `SELECT ${INVITATION_COLUMNS}
       FROM project_invitations i JOIN projects p ON p.id = i.project_id
       WHERE i.project_id = $1 ORDER BY i.created_at DESC`,
      [projectId],
    );
  }

  /**
   * Creates an invitation, or re-sends the open one for the same email with a
   * fresh token, role, and deadline, so an old link stops working.
   */
  async upsertInvitation(invitation: NewInvitation): Promise<InvitationRow> {
    const [row] = await this.dataSource.query<InvitationRow[]>(
      `WITH saved AS (
         INSERT INTO project_invitations
           (project_id, email, role, token_hash, invited_by, invited_by_name, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (project_id, email) WHERE status = 'pending' DO UPDATE
           SET role = EXCLUDED.role, token_hash = EXCLUDED.token_hash,
               invited_by = EXCLUDED.invited_by, invited_by_name = EXCLUDED.invited_by_name,
               expires_at = EXCLUDED.expires_at, created_at = now()
         RETURNING *
       )
       SELECT ${INVITATION_COLUMNS} FROM saved i JOIN projects p ON p.id = i.project_id`,
      [
        invitation.projectId,
        invitation.email,
        invitation.role,
        invitation.tokenHash,
        invitation.invitedBy.id,
        invitation.invitedBy.name,
        invitation.expiresAt,
      ],
    );
    return row;
  }

  /** Returns `false` when no such invitation exists in the project. */
  async revokeInvitation(projectId: string, invitationId: string): Promise<boolean> {
    const [row] = await this.dataSource.query<{ found: boolean }[]>(
      `WITH revoked AS (
         UPDATE project_invitations SET status = 'revoked'
         WHERE project_id = $1 AND id = $2 AND status = 'pending'
       )
       SELECT EXISTS (
         SELECT 1 FROM project_invitations WHERE project_id = $1 AND id = $2
       ) AS found`,
      [projectId, invitationId],
    );
    return row.found;
  }

  async findInvitationByTokenHash(tokenHash: string): Promise<InvitationRow | null> {
    const [row] = await this.dataSource.query<InvitationRow[]>(
      `SELECT ${INVITATION_COLUMNS}
       FROM project_invitations i JOIN projects p ON p.id = i.project_id
       WHERE i.token_hash = $1`,
      [tokenHash],
    );
    return row ?? null;
  }

  /**
   * Marks the invitation accepted and adds the member in one transaction.
   * Returns `false` if the invitation stopped being open in the meantime. An
   * existing membership keeps its role.
   */
  accept(invitationId: string, user: AuthenticatedUser): Promise<boolean> {
    return this.dataSource.transaction(async (manager) => {
      // UPDATE ... RETURNING through TypeORM yields [rows, count], so select from a CTE.
      const [invitation] = await manager.query<{ projectId: string; role: EditableRole }[]>(
        `WITH accepted AS (
           UPDATE project_invitations SET status = 'accepted'
           WHERE id = $1 AND status = 'pending' AND expires_at > now()
           RETURNING project_id, role
         )
         SELECT project_id AS "projectId", role FROM accepted`,
        [invitationId],
      );
      if (!invitation) return false;
      await manager.query(
        `INSERT INTO project_members (project_id, user_id, role, name, email)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (project_id, user_id) DO NOTHING`,
        [invitation.projectId, user.id, invitation.role, user.name, user.email],
      );
      return true;
    });
  }

  /** Returns `false` if the invitation stopped being open in the meantime. */
  async decline(invitationId: string): Promise<boolean> {
    const rows = await this.dataSource.query<{ id: string }[]>(
      `WITH declined AS (
         UPDATE project_invitations SET status = 'declined'
         WHERE id = $1 AND status = 'pending' AND expires_at > now()
         RETURNING id
       )
       SELECT id FROM declined`,
      [invitationId],
    );
    return rows.length > 0;
  }
}
