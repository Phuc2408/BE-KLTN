import { Injectable } from '@nestjs/common';
import { DataSource, type EntityManager } from 'typeorm';
import type {
  ConferencePerson,
  ConferenceRow,
  ConferenceSettings,
  GroupRow,
} from './conference.types';

const CONFERENCE_COLUMNS = `
  c.id, c.name, c.description, c.website, c.deadline::text AS deadline,
  c.max_pages AS "maxPages", c.template_id AS "templateId", c.template_name AS "templateName",
  c.template_content AS "templateContent", c.invite_code AS "inviteCode",
  c.advisor_id AS "advisorId", c.advisor_name AS "advisorName",
  c.advisor_email AS "advisorEmail", c.created_at AS "createdAt",
  COALESCE((SELECT jsonb_agg(jsonb_build_object('email',r.email,'accountId',r.account_id,'name',r.name)
    ORDER BY r.assigned_at,r.email) FROM conference_reviewers r
    WHERE r.conference_id=c.id AND r.active),'[]'::jsonb) AS reviewers`;

/** Members in the order they joined. */
const GROUP_COLUMNS = `
  g.id, g.conference_id AS "conferenceId", g.name, g.invite_code AS "inviteCode",
  g.created_at AS "createdAt",
  COALESCE((SELECT array_agg(m.email ORDER BY m.created_at, m.email)
            FROM conference_group_members m WHERE m.group_id = g.id), '{}')::text[]
    AS "memberEmails"`;

/** Conferences, their students, groups and join codes. Plain SQL, like the rest of the service. */
@Injectable()
export class ConferencesRepository {
  constructor(private readonly dataSource: DataSource) {}

  async findConference(conferenceId: string): Promise<ConferenceRow | null> {
    const [row] = await this.dataSource.query<ConferenceRow[]>(
      `SELECT ${CONFERENCE_COLUMNS} FROM conferences c WHERE c.id = $1`,
      [conferenceId],
    );
    return row ?? null;
  }

  async findConferenceByInvite(code: string): Promise<ConferenceRow | null> {
    const [row] = await this.dataSource.query<ConferenceRow[]>(
      `SELECT ${CONFERENCE_COLUMNS} FROM conferences c WHERE c.invite_code = $1`,
      [code],
    );
    return row ?? null;
  }

  /** Conferences the caller advises or studies in, newest first; `advisorId` null advises none. */
  listForUser(advisorId: string | null, email: string, admin = false): Promise<ConferenceRow[]> {
    return this.dataSource.query<ConferenceRow[]>(
      `SELECT ${CONFERENCE_COLUMNS} FROM conferences c
       WHERE $3::boolean
          OR ($1::uuid IS NOT NULL AND EXISTS(SELECT 1 FROM conference_reviewers r
               WHERE r.conference_id=c.id AND r.email=$2 AND r.active))
          OR EXISTS (SELECT 1 FROM conference_members m
                     WHERE m.conference_id = c.id AND m.email = $2)
       ORDER BY c.created_at DESC`,
      [advisorId, email, admin],
    );
  }

  async memberEmails(conferenceIds: string[]): Promise<Map<string, string[]>> {
    const result = new Map<string, string[]>(conferenceIds.map((id) => [id, []]));
    if (conferenceIds.length === 0) return result;
    const rows = await this.dataSource.query<{ conferenceId: string; email: string }[]>(
      `SELECT conference_id AS "conferenceId", email FROM conference_members
       WHERE conference_id = ANY($1::uuid[]) ORDER BY created_at, email`,
      [conferenceIds],
    );
    for (const row of rows) result.get(row.conferenceId)?.push(row.email);
    return result;
  }

  async isMember(conferenceId: string, email: string): Promise<boolean> {
    const rows = await this.dataSource.query<unknown[]>(
      'SELECT 1 FROM conference_members WHERE conference_id = $1 AND email = $2',
      [conferenceId, email],
    );
    return rows.length > 0;
  }

  async create(
    settings: ConferenceSettings,
    advisor: ConferencePerson,
    inviteCode: string,
    memberEmails: string[],
    reviewerEmails: string[] = [],
  ): Promise<string> {
    return this.dataSource.transaction(async (manager) => {
      const [{ id }] = await manager.query<{ id: string }[]>(
        `INSERT INTO conferences (name, description, website, deadline, max_pages, template_id,
           template_name, template_content, invite_code, advisor_id, advisor_name, advisor_email)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
         RETURNING id`,
        [
          settings.name,
          settings.description,
          settings.website,
          settings.deadline,
          settings.maxPages,
          settings.templateId,
          settings.templateName,
          settings.templateContent,
          inviteCode,
          advisor.id,
          advisor.name,
          advisor.email,
        ],
      );
      await insertMembers(manager, id, memberEmails);
      for (const email of reviewerEmails)
        await manager.query('INSERT INTO conference_reviewers(conference_id,email) VALUES($1,$2)', [
          id,
          email,
        ]);
      return id;
    });
  }

  async update(conferenceId: string, settings: ConferenceSettings): Promise<void> {
    await this.dataSource.query(
      `UPDATE conferences SET name = $2, description = $3, website = $4, deadline = $5,
         max_pages = $6, template_id = $7, template_name = $8, template_content = $9
       WHERE id = $1`,
      [
        conferenceId,
        settings.name,
        settings.description,
        settings.website,
        settings.deadline,
        settings.maxPages,
        settings.templateId,
        settings.templateName,
        settings.templateContent,
      ],
    );
  }

  async replaceReviewers(conferenceId: string, emails: string[]): Promise<void> {
    await this.dataSource.transaction(async (manager) => {
      await manager.query('SELECT id FROM conferences WHERE id=$1 FOR UPDATE', [conferenceId]);
      await manager.query(
        'UPDATE conference_reviewers SET active=false WHERE conference_id=$1 AND NOT(email=ANY($2::text[]))',
        [conferenceId, emails],
      );
      for (const email of emails)
        await manager.query(
          `INSERT INTO conference_reviewers(conference_id,email) VALUES($1,$2)
         ON CONFLICT(conference_id,email) DO UPDATE SET active=true`,
          [conferenceId, email],
        );
      await manager.query(
        'SELECT recompute_paper_review(id) FROM papers WHERE conference_id=$1 ORDER BY id',
        [conferenceId],
      );
    });
  }

  async setInviteCode(conferenceId: string, code: string): Promise<void> {
    await this.dataSource.query('UPDATE conferences SET invite_code = $2 WHERE id = $1', [
      conferenceId,
      code,
    ]);
  }

  async delete(conferenceId: string): Promise<void> {
    await this.dataSource.query('DELETE FROM conferences WHERE id = $1', [conferenceId]);
  }

  /**
   * Makes `emails` the conference's students and returns who is new. Someone
   * taken out leaves their group too, through the foreign key.
   */
  async replaceMembers(conferenceId: string, emails: string[]): Promise<string[]> {
    return this.dataSource.transaction(async (manager) => {
      await manager.query(
        `DELETE FROM conference_members
         WHERE conference_id = $1 AND NOT (email = ANY($2::text[]))`,
        [conferenceId, emails],
      );
      return insertMembers(manager, conferenceId, emails);
    });
  }

  async addMembers(conferenceId: string, emails: string[]): Promise<string[]> {
    return insertMembers(this.dataSource.manager, conferenceId, emails);
  }

  // ------------------------------------------------------------- groups

  listGroups(conferenceId: string): Promise<GroupRow[]> {
    return this.dataSource.query<GroupRow[]>(
      `SELECT ${GROUP_COLUMNS} FROM conference_groups g WHERE g.conference_id = $1`,
      [conferenceId],
    );
  }

  async findGroup(groupId: string): Promise<GroupRow | null> {
    const [row] = await this.dataSource.query<GroupRow[]>(
      `SELECT ${GROUP_COLUMNS} FROM conference_groups g WHERE g.id = $1`,
      [groupId],
    );
    return row ?? null;
  }

  async findGroupByInvite(code: string): Promise<GroupRow | null> {
    const [row] = await this.dataSource.query<GroupRow[]>(
      `SELECT ${GROUP_COLUMNS} FROM conference_groups g WHERE g.invite_code = $1`,
      [code],
    );
    return row ?? null;
  }

  async groupOfMember(conferenceId: string, email: string): Promise<GroupRow | null> {
    const [row] = await this.dataSource.query<GroupRow[]>(
      `SELECT ${GROUP_COLUMNS} FROM conference_groups g
       JOIN conference_group_members gm ON gm.group_id = g.id
       WHERE gm.conference_id = $1 AND gm.email = $2`,
      [conferenceId, email],
    );
    return row ?? null;
  }

  /** The group the student is in, per conference. */
  async groupIdsOf(email: string, conferenceIds: string[]): Promise<Map<string, string>> {
    if (conferenceIds.length === 0) return new Map();
    const rows = await this.dataSource.query<{ conferenceId: string; groupId: string }[]>(
      `SELECT conference_id AS "conferenceId", group_id AS "groupId"
       FROM conference_group_members
       WHERE email = $1 AND conference_id = ANY($2::uuid[])`,
      [email, conferenceIds],
    );
    return new Map(rows.map((row) => [row.conferenceId, row.groupId]));
  }

  /** Which of `emails` already have a group in the conference, with its name. */
  async groupNamesOf(conferenceId: string, emails: string[]): Promise<Map<string, string>> {
    if (emails.length === 0) return new Map();
    const rows = await this.dataSource.query<{ email: string; name: string }[]>(
      `SELECT gm.email, g.name FROM conference_group_members gm
       JOIN conference_groups g ON g.id = gm.group_id
       WHERE gm.conference_id = $1 AND gm.email = ANY($2::text[])`,
      [conferenceId, emails],
    );
    return new Map(rows.map((row) => [row.email, row.name]));
  }

  async ungroupedEmails(conferenceId: string): Promise<string[]> {
    const rows = await this.dataSource.query<{ email: string }[]>(
      `SELECT m.email FROM conference_members m
       WHERE m.conference_id = $1
         AND NOT EXISTS (SELECT 1 FROM conference_group_members gm
                         WHERE gm.conference_id = m.conference_id AND gm.email = m.email)
       ORDER BY m.created_at, m.email`,
      [conferenceId],
    );
    return rows.map((row) => row.email);
  }

  async groupNameTaken(conferenceId: string, name: string, exceptId?: string): Promise<boolean> {
    const rows = await this.dataSource.query<unknown[]>(
      `SELECT 1 FROM conference_groups
       WHERE conference_id = $1 AND lower(name) = lower($2) AND ($3::uuid IS NULL OR id <> $3)`,
      [conferenceId, name, exceptId ?? null],
    );
    return rows.length > 0;
  }

  /** A student who creates a group is its first member. */
  async createGroup(
    conferenceId: string,
    name: string,
    inviteCode: string,
    firstMember: string | null,
  ): Promise<string> {
    return this.dataSource.transaction(async (manager) => {
      const [{ id }] = await manager.query<{ id: string }[]>(
        `INSERT INTO conference_groups (conference_id, name, invite_code)
         VALUES ($1, $2, $3) RETURNING id`,
        [conferenceId, name, inviteCode],
      );
      if (firstMember) await insertGroupMembers(manager, id, conferenceId, [firstMember]);
      return id;
    });
  }

  async renameGroup(groupId: string, name: string): Promise<void> {
    await this.dataSource.query('UPDATE conference_groups SET name = $2 WHERE id = $1', [
      groupId,
      name,
    ]);
  }

  async deleteGroup(groupId: string): Promise<void> {
    await this.dataSource.query('DELETE FROM conference_groups WHERE id = $1', [groupId]);
  }

  async setGroupInviteCode(groupId: string, code: string): Promise<void> {
    await this.dataSource.query('UPDATE conference_groups SET invite_code = $2 WHERE id = $1', [
      groupId,
      code,
    ]);
  }

  /** Puts people in the group, adding to the conference whoever is not in it yet. */
  async addGroupMembers(groupId: string, conferenceId: string, emails: string[]): Promise<void> {
    await this.dataSource.transaction(async (manager) => {
      await insertMembers(manager, conferenceId, emails);
      await insertGroupMembers(manager, groupId, conferenceId, emails);
    });
  }

  async removeGroupMember(groupId: string, email: string): Promise<void> {
    await this.dataSource.query(
      'DELETE FROM conference_group_members WHERE group_id = $1 AND email = $2',
      [groupId, email],
    );
  }

  async paperCountInGroup(groupId: string): Promise<number> {
    const [{ count }] = await this.dataSource.query<{ count: number }[]>(
      'SELECT count(*)::int AS count FROM papers WHERE group_id = $1',
      [groupId],
    );
    return count;
  }
}

/** Adds students, skipping those already in; returns who was added. */
async function insertMembers(
  manager: EntityManager,
  conferenceId: string,
  emails: string[],
): Promise<string[]> {
  if (emails.length === 0) return [];
  const rows = await manager.query<{ email: string }[]>(
    `INSERT INTO conference_members (conference_id, email)
     SELECT $1::uuid, email FROM unnest($2::text[]) WITH ORDINALITY AS t(email, position)
     ORDER BY position
     ON CONFLICT DO NOTHING
     RETURNING email`,
    [conferenceId, emails],
  );
  return rows.map((row) => row.email);
}

async function insertGroupMembers(
  manager: EntityManager,
  groupId: string,
  conferenceId: string,
  emails: string[],
): Promise<void> {
  await manager.query(
    `INSERT INTO conference_group_members (group_id, conference_id, email)
     SELECT $1::uuid, $2::uuid, email FROM unnest($3::text[]) WITH ORDINALITY AS t(email, position)
     ORDER BY position`,
    [groupId, conferenceId, emails],
  );
}
