import { Injectable } from '@nestjs/common';
import { DataSource, type EntityManager } from 'typeorm';
import { ApiException } from '../../shared/http';
import type {
  ConferencePerson,
  ConferenceRole,
  PaperCommentDto,
  PaperDto,
  PaperEventDto,
  PaperEventType,
  PaperLinkDto,
  PaperRow,
  PaperStatus,
  PaperVersionDto,
  PaperReview,
  ExternalSubmission,
  ReviewDecision,
  PdfTextSelection,
} from './conference.types';

/** A paper carries its group's name and members, read live from the group. */
const PAPER_COLUMNS = `
  p.id, p.conference_id AS "conferenceId", p.group_id AS "groupId", p.project_id AS "projectId",
  p.title, g.name AS "groupName",
  COALESCE((SELECT array_agg(m.email ORDER BY m.created_at, m.email)
            FROM conference_group_members m WHERE m.group_id = p.group_id), '{}')::text[]
    AS "memberEmails",
  p.status, p.approved_version_id AS "approvedVersionId",
  p.created_at AS "createdAt", p.updated_at AS "updatedAt"`;

const PAPER_FROM = 'FROM papers p JOIN conference_groups g ON g.id = p.group_id';

/** Ids of the objects in storage (PDF versions and comment images) of the matching papers. */
const FILE_IDS = (where: string): string => `
  SELECT v.id FROM paper_versions v JOIN papers p ON p.id = v.paper_id WHERE ${where}
  UNION ALL
  SELECT a.id FROM paper_comment_attachments a
  JOIN paper_comments c ON c.id = a.comment_id JOIN papers p ON p.id = c.paper_id WHERE ${where}`;

export interface NewVersion {
  id: string;
  fileName: string;
  size: number;
  pageCount: number | null;
  note: string;
}

export interface NewComment {
  parentId?: string | null;
  versionId: string;
  page: number | null;
  x: number | null;
  y: number | null;
  text: string;
  attachments: { id: string; name: string; mimeType: string; size: number }[];
  selection?: PdfTextSelection | null;
}

export interface StatusChange {
  status: PaperStatus;
  approvedVersionId: string | null;
  event: PaperEventType;
  note: string;
  versionNumber: number | null;
}

interface PersonColumns {
  personId: string;
  personName: string;
  personEmail: string;
}

const person = (row: PersonColumns): ConferencePerson => ({
  id: row.personId,
  name: row.personName,
  email: row.personEmail,
});

@Injectable()
export class PapersRepository {
  constructor(private readonly dataSource: DataSource) {}

  /** Most recently changed first; `groupId` narrows to one group's papers. */
  listPapers(conferenceId: string, groupId?: string | null): Promise<PaperRow[]> {
    return this.dataSource.query<PaperRow[]>(
      `SELECT ${PAPER_COLUMNS} ${PAPER_FROM}
       WHERE p.conference_id = $1 AND ($2::uuid IS NULL OR p.group_id = $2)
       ORDER BY p.updated_at DESC`,
      [conferenceId, groupId ?? null],
    );
  }

  /** Enough to count each conference's papers by status, per group. */
  statusesIn(
    conferenceIds: string[],
  ): Promise<{ conferenceId: string; groupId: string; status: PaperStatus }[]> {
    if (conferenceIds.length === 0) return Promise.resolve([]);
    return this.dataSource.query(
      `SELECT conference_id AS "conferenceId", group_id AS "groupId", status
       FROM papers WHERE conference_id = ANY($1::uuid[])`,
      [conferenceIds],
    );
  }

  async findPaper(paperId: string): Promise<PaperRow | null> {
    const [row] = await this.dataSource.query<PaperRow[]>(
      `SELECT ${PAPER_COLUMNS} ${PAPER_FROM} WHERE p.id = $1`,
      [paperId],
    );
    return row ?? null;
  }

  async findPaperByProject(projectId: string): Promise<PaperRow | null> {
    const [row] = await this.dataSource.query<PaperRow[]>(
      `SELECT ${PAPER_COLUMNS} ${PAPER_FROM} WHERE p.project_id = $1`,
      [projectId],
    );
    return row ?? null;
  }

  /** Versions, comments and history for each paper, in one query apiece. */
  async toDtos(rows: PaperRow[]): Promise<PaperDto[]> {
    if (rows.length === 0) return [];
    const ids = rows.map((row) => row.id);
    const [versions, comments, attachments, events, reviews, submissions] = await Promise.all([
      this.dataSource.query<
        (PersonColumns & { paperId: string } & Omit<
            PaperVersionDto,
            'submittedBy' | 'submittedAt'
          > & { submittedAt: Date })[]
      >(
        `SELECT paper_id AS "paperId", id, number, file_name AS "fileName", size,
           page_count AS "pageCount", note, submitted_at AS "submittedAt",
           submitted_by_id AS "personId", submitted_by_name AS "personName",
           submitted_by_email AS "personEmail"
         FROM paper_versions WHERE paper_id = ANY($1::uuid[]) ORDER BY number`,
        [ids],
      ),
      this.dataSource.query<
        (PersonColumns & {
          paperId: string;
          id: string;
          versionId: string;
          page: number | null;
          x: number | null;
          y: number | null;
          text: string;
          authorRole: ConferenceRole;
          createdAt: Date;
          resolved: boolean;
          parentId: string | null;
          selection: PdfTextSelection | null;
        })[]
      >(
        `SELECT paper_id AS "paperId", id, version_id AS "versionId", page, x, y, text, selection,
           author_role AS "authorRole", created_at AS "createdAt", resolved, parent_id AS "parentId",
           author_id AS "personId", author_name AS "personName", author_email AS "personEmail"
         FROM paper_comments WHERE paper_id = ANY($1::uuid[]) ORDER BY created_at, id`,
        [ids],
      ),
      this.dataSource.query<
        { commentId: string; id: string; name: string; mimeType: string; size: number }[]
      >(
        `SELECT a.comment_id AS "commentId", a.id, a.name, a.mime_type AS "mimeType", a.size
         FROM paper_comment_attachments a JOIN paper_comments c ON c.id = a.comment_id
         WHERE c.paper_id = ANY($1::uuid[]) ORDER BY a.position`,
        [ids],
      ),
      this.dataSource.query<
        (PersonColumns & {
          paperId: string;
          id: string;
          type: PaperEventType;
          at: Date;
          note: string;
          versionNumber: number | null;
        })[]
      >(
        `SELECT paper_id AS "paperId", id, type, at, note, version_number AS "versionNumber",
           by_id AS "personId", by_name AS "personName", by_email AS "personEmail"
         FROM paper_events WHERE paper_id = ANY($1::uuid[]) ORDER BY at, id`,
        [ids],
      ),
      this.dataSource.query<
        (PersonColumns & {
          paperId: string;
          versionId: string;
          decision: ReviewDecision;
          note: string;
          decidedAt: Date;
          currentlyAssigned: boolean;
        })[]
      >(
        `SELECT d.paper_id AS "paperId",d.version_id AS "versionId",d.decision,d.note,d.decided_at AS "decidedAt",
          d.reviewer_id AS "personId",d.reviewer_name AS "personName",d.reviewer_email AS "personEmail",
          COALESCE(r.active AND r.account_id=d.reviewer_id,false) AS "currentlyAssigned"
         FROM paper_review_decisions d JOIN papers p ON p.id=d.paper_id
         LEFT JOIN conference_reviewers r ON r.conference_id=p.conference_id AND r.email=d.reviewer_email
         WHERE d.paper_id=ANY($1::uuid[]) ORDER BY d.decided_at,d.reviewer_email`,
        [ids],
      ),
      this.dataSource.query<
        (PersonColumns & { paperId: string; versionId: string; confirmedAt: Date })[]
      >(
        `SELECT paper_id AS "paperId",version_id AS "versionId",confirmed_at AS "confirmedAt",
          submitted_by_id AS "personId",submitted_by_name AS "personName",submitted_by_email AS "personEmail"
         FROM paper_external_submissions WHERE paper_id=ANY($1::uuid[]) ORDER BY confirmed_at,id`,
        [ids],
      ),
    ]);

    const attachmentsOf = groupBy(attachments, (row) => row.commentId);
    const versionsOf = groupBy(versions, (row) => row.paperId);
    const commentsOf = groupBy(comments, (row) => row.paperId);
    const eventsOf = groupBy(events, (row) => row.paperId);
    const reviewsOf = groupBy(reviews, (row) => row.paperId);
    const submissionsOf = groupBy(submissions, (row) => row.paperId);

    return rows.map((row) => ({
      id: row.id,
      conferenceId: row.conferenceId,
      groupId: row.groupId,
      projectId: row.projectId,
      title: row.title,
      groupName: row.groupName,
      memberEmails: row.memberEmails,
      status: row.status,
      approvedVersionId: row.approvedVersionId,
      reviews: (reviewsOf.get(row.id) ?? []).map((review): PaperReview => ({
        versionId: review.versionId,
        reviewer: person(review),
        decision: review.decision,
        note: review.note,
        decidedAt: review.decidedAt.toISOString(),
        currentlyAssigned: review.currentlyAssigned,
      })),
      externalSubmissions: (submissionsOf.get(row.id) ?? []).map(
        (submission): ExternalSubmission => ({
          versionId: submission.versionId,
          confirmedAt: submission.confirmedAt.toISOString(),
          confirmedBy: person(submission),
        }),
      ),
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
      versions: (versionsOf.get(row.id) ?? []).map((version): PaperVersionDto => ({
        id: version.id,
        number: version.number,
        fileName: version.fileName,
        size: version.size,
        pageCount: version.pageCount,
        note: version.note,
        submittedAt: version.submittedAt.toISOString(),
        submittedBy: person(version),
      })),
      comments: (commentsOf.get(row.id) ?? []).map((comment): PaperCommentDto => ({
        id: comment.id,
        versionId: comment.versionId,
        page: comment.page,
        x: comment.x,
        y: comment.y,
        text: comment.text,
        attachments: (attachmentsOf.get(comment.id) ?? []).map(({ id, name, mimeType, size }) => ({
          id,
          name,
          mimeType,
          size,
        })),
        author: person(comment),
        authorRole: comment.authorRole,
        createdAt: comment.createdAt.toISOString(),
        resolved: comment.resolved,
        parentId: comment.parentId,
        selection: comment.selection ?? null,
      })),
      history: (eventsOf.get(row.id) ?? []).map((event): PaperEventDto => ({
        id: event.id,
        type: event.type,
        at: event.at.toISOString(),
        by: person(event),
        note: event.note,
        versionNumber: event.versionNumber,
      })),
    }));
  }

  async create(
    input: { conferenceId: string; groupId: string; projectId: string; title: string },
    by: ConferencePerson,
  ): Promise<string> {
    return this.dataSource.transaction(async (manager) => {
      const [{ id }] = await manager.query<{ id: string }[]>(
        `INSERT INTO papers (conference_id, group_id, project_id, title)
         VALUES ($1, $2, $3, $4) RETURNING id`,
        [input.conferenceId, input.groupId, input.projectId, input.title],
      );
      await manager.query(
        `INSERT INTO paper_events (paper_id, type, by_id, by_name, by_email)
         VALUES ($1, 'created', $2, $3, $4)`,
        [id, by.id, by.name, by.email],
      );
      return id;
    });
  }

  async isProjectAttached(projectId: string): Promise<boolean> {
    const rows = await this.dataSource.query<unknown[]>(
      'SELECT 1 FROM papers WHERE project_id = $1',
      [projectId],
    );
    return rows.length > 0;
  }

  async rename(paperId: string, title: string): Promise<void> {
    await this.dataSource.query('UPDATE papers SET title = $2, updated_at = now() WHERE id = $1', [
      paperId,
      title,
    ]);
  }

  /** Returns the ids of the paper's objects in storage, now unreachable. */
  async delete(paperId: string): Promise<string[]> {
    return this.dataSource.transaction(async (manager) => {
      const files = await manager.query<{ id: string }[]>(FILE_IDS('p.id = $1'), [paperId]);
      await manager.query('DELETE FROM papers WHERE id = $1', [paperId]);
      return files.map((file) => file.id);
    });
  }

  async fileIdsInConference(conferenceId: string): Promise<string[]> {
    const rows = await this.dataSource.query<{ id: string }[]>(FILE_IDS('p.conference_id = $1'), [
      conferenceId,
    ]);
    return rows.map((row) => row.id);
  }

  /**
   * Numbers the version after the paper's last one, marks the paper submitted
   * and records the event, all under a lock on the paper.
   */
  async addVersion(paperId: string, version: NewVersion, by: ConferencePerson): Promise<number> {
    return this.dataSource.transaction(async (manager) => {
      await manager.query(
        'SELECT c.id FROM conferences c JOIN papers p ON p.conference_id=c.id WHERE p.id=$1 FOR UPDATE OF c',
        [paperId],
      );
      await manager.query('SELECT 1 FROM papers WHERE id = $1 FOR UPDATE', [paperId]);
      const [{ number }] = await manager.query<{ number: number }[]>(
        `INSERT INTO paper_versions (id, paper_id, number, file_name, size, page_count, note,
           submitted_by_id, submitted_by_name, submitted_by_email)
         SELECT $1::uuid, $2::uuid, COALESCE(max(number), 0) + 1, $3::text, $4::int, $5::int,
           $6::text, $7::uuid, $8::text, $9::text
         FROM paper_versions WHERE paper_id = $2::uuid
         RETURNING number`,
        [
          version.id,
          paperId,
          version.fileName,
          version.size,
          version.pageCount,
          version.note,
          by.id,
          by.name,
          by.email,
        ],
      );
      await manager.query(
        `UPDATE papers SET status = 'submitted', approved_version_id = NULL, updated_at = now()
         WHERE id = $1`,
        [paperId],
      );
      await manager.query(
        `INSERT INTO paper_events (paper_id, type, by_id, by_name, by_email, note, version_number)
         VALUES ($1, 'submitted', $2, $3, $4, $5, $6)`,
        [paperId, by.id, by.name, by.email, version.note, number],
      );
      return number;
    });
  }

  async findVersion(
    paperId: string,
    versionId: string,
  ): Promise<{ id: string; number: number; fileName: string; pageCount: number | null } | null> {
    const [row] = await this.dataSource.query<
      { id: string; number: number; fileName: string; pageCount: number | null }[]
    >(
      `SELECT id, number, file_name AS "fileName", page_count AS "pageCount" FROM paper_versions
       WHERE paper_id = $1 AND id = $2`,
      [paperId, versionId],
    );
    return row ?? null;
  }

  async addComment(
    paperId: string,
    comment: NewComment,
    by: ConferencePerson,
    role: ConferenceRole,
  ): Promise<string> {
    return this.dataSource.transaction(async (manager) => {
      const [{ id }] = await manager.query<{ id: string }[]>(
        `INSERT INTO paper_comments (paper_id, version_id, page, x, y, text,
           author_id, author_name, author_email, author_role, selection)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb) RETURNING id`,
        [
          paperId,
          comment.versionId,
          comment.page,
          comment.x,
          comment.y,
          comment.text,
          by.id,
          by.name,
          by.email,
          role,
          comment.selection ? JSON.stringify(comment.selection) : null,
        ],
      );
      if (comment.parentId) {
        const parent = await manager.query<{ id: string }[]>(
          'SELECT id FROM paper_comments WHERE id=$1 AND paper_id=$2 AND version_id=$3 FOR KEY SHARE',
          [comment.parentId, paperId, comment.versionId],
        );
        if (!parent.length)
          throw new ApiException(
            'COMMENT_NOT_FOUND',
            'The parent comment is not on this version.',
            404,
          );
        await manager.query('UPDATE paper_comments SET parent_id=$2 WHERE id=$1', [
          id,
          comment.parentId,
        ]);
      }
      for (const [position, attachment] of comment.attachments.entries()) {
        await manager.query(
          `INSERT INTO paper_comment_attachments (id, comment_id, position, name, mime_type, size)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [attachment.id, id, position, attachment.name, attachment.mimeType, attachment.size],
        );
      }
      await manager.query('UPDATE papers SET updated_at = now() WHERE id = $1', [paperId]);
      return id;
    });
  }

  async findComment(
    paperId: string,
    commentId: string,
  ): Promise<{
    id: string;
    authorId: string;
    attachmentIds: string[];
    versionId: string;
    page: number | null;
    x: number | null;
    y: number | null;
  } | null> {
    const [row] = await this.dataSource.query<
      {
        id: string;
        authorId: string;
        attachmentIds: string[];
        versionId: string;
        page: number | null;
        x: number | null;
        y: number | null;
      }[]
    >(
      `SELECT c.id, c.author_id AS "authorId",c.version_id AS "versionId",c.page,c.x,c.y,
         COALESCE((SELECT array_agg(a.id::text) FROM paper_comment_attachments a
                   WHERE a.comment_id = c.id), '{}')::text[] AS "attachmentIds"
       FROM paper_comments c WHERE c.paper_id = $1 AND c.id = $2`,
      [paperId, commentId],
    );
    return row ?? null;
  }

  async setCommentResolved(commentId: string, resolved: boolean): Promise<void> {
    await this.dataSource.query('UPDATE paper_comments SET resolved = $2 WHERE id = $1', [
      commentId,
      resolved,
    ]);
  }

  async deleteComment(commentId: string): Promise<void> {
    await this.dataSource.query('DELETE FROM paper_comments WHERE id = $1', [commentId]);
  }

  async findAttachment(
    paperId: string,
    attachmentId: string,
  ): Promise<{ id: string; name: string; mimeType: string } | null> {
    const [row] = await this.dataSource.query<{ id: string; name: string; mimeType: string }[]>(
      `SELECT a.id, a.name, a.mime_type AS "mimeType"
       FROM paper_comment_attachments a JOIN paper_comments c ON c.id = a.comment_id
       WHERE c.paper_id = $1 AND a.id = $2`,
      [paperId, attachmentId],
    );
    return row ?? null;
  }

  /** Review and completion: the new status and the event that records it. */
  async recordReview(
    paperId: string,
    versionId: string,
    decision: ReviewDecision,
    note: string,
    by: ConferencePerson,
  ): Promise<void> {
    await this.dataSource.transaction(async (manager) => {
      const paper = await this.lockCurrentVersion(manager, paperId);
      if (!paper.versionId || paper.versionId !== versionId) {
        throw new ApiException(
          'PAPER_VERSION_STALE',
          'A newer PDF exists. Open the current version to review it.',
          409,
        );
      }
      await this.requireAssignment(manager, paper.conferenceId, by);
      await manager.query(
        'UPDATE conference_reviewers SET account_id=$3,name=$4 WHERE conference_id=$1 AND email=$2',
        [paper.conferenceId, by.email, by.id, by.name],
      );
      await manager.query(
        `INSERT INTO paper_review_decisions(paper_id,version_id,reviewer_email,reviewer_id,reviewer_name,decision,note)
         VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(paper_id,version_id,reviewer_email)
         DO UPDATE SET reviewer_id=EXCLUDED.reviewer_id,reviewer_name=EXCLUDED.reviewer_name,
           decision=EXCLUDED.decision,note=EXCLUDED.note,decided_at=now()`,
        [paperId, versionId, by.email, by.id, by.name, decision, note],
      );
      await manager.query(
        `INSERT INTO paper_events(paper_id,type,by_id,by_name,by_email,note,version_number)
         VALUES($1,$2,$3,$4,$5,$6,$7)`,
        [paperId, decision, by.id, by.name, by.email, note, paper.number],
      );
      await manager.query('SELECT recompute_paper_review($1)', [paperId]);
    });
  }

  async confirmExternalSubmission(
    paperId: string,
    versionId: string,
    by: ConferencePerson,
  ): Promise<boolean> {
    return this.dataSource.transaction(async (manager) => {
      const paper = await this.lockCurrentVersion(manager, paperId);
      await this.requireAssignment(manager, paper.conferenceId, by);
      if (!versionId || paper.versionId !== versionId || paper.approvedVersionId !== versionId) {
        throw new ApiException(
          'PAPER_VERSION_STALE',
          'This needs the current PDF approved by every lecturer.',
          409,
        );
      }
      const inserted = await manager.query<{ id: string }[]>(
        `INSERT INTO paper_external_submissions(paper_id,version_id,submitted_by_id,submitted_by_email,submitted_by_name)
         VALUES($1,$2,$3,$4,$5) ON CONFLICT(paper_id,version_id) DO NOTHING RETURNING id`,
        [paperId, versionId, by.id, by.email, by.name],
      );
      if (inserted.length)
        await manager.query(
          `INSERT INTO paper_events(paper_id,type,by_id,by_name,by_email,note,version_number)
         VALUES($1,'completed',$2,$3,$4,'A lecturer confirmed the PDF was submitted to the conference.',$5)`,
          [paperId, by.id, by.name, by.email, paper.number],
        );
      await manager.query('SELECT recompute_paper_review($1)', [paperId]);
      return inserted.length > 0;
    });
  }

  private async requireAssignment(
    manager: EntityManager,
    conferenceId: string,
    by: ConferencePerson,
  ): Promise<void> {
    const assignments = await manager.query<{ id: string }[]>(
      `SELECT 1 FROM conference_reviewers WHERE conference_id=$1 AND email=$2 AND active
        AND (account_id IS NULL OR account_id=$3)`,
      [conferenceId, by.email, by.id],
    );
    if (!assignments.length)
      throw new ApiException(
        'CONFERENCE_FORBIDDEN',
        'You are no longer assigned to review this conference.',
        403,
      );
  }

  private async lockCurrentVersion(
    manager: EntityManager,
    paperId: string,
  ): Promise<{
    conferenceId: string;
    versionId: string | null;
    number: number | null;
    approvedVersionId: string | null;
  }> {
    await manager.query(
      'SELECT c.id FROM conferences c JOIN papers p ON p.conference_id=c.id WHERE p.id=$1 FOR UPDATE OF c',
      [paperId],
    );
    const [paper] = await manager.query<
      { conferenceId: string; approvedVersionId: string | null }[]
    >(
      'SELECT conference_id AS "conferenceId",approved_version_id AS "approvedVersionId" FROM papers WHERE id=$1 FOR UPDATE',
      [paperId],
    );
    if (!paper) throw new ApiException('PAPER_NOT_FOUND', 'Paper not found.', 404);
    const [version] = await manager.query<{ id: string; number: number }[]>(
      'SELECT id,number FROM paper_versions WHERE paper_id=$1 ORDER BY number DESC LIMIT 1',
      [paperId],
    );
    return { ...paper, versionId: version?.id ?? null, number: version?.number ?? null };
  }

  async changeStatus(paperId: string, change: StatusChange, by: ConferencePerson): Promise<void> {
    await this.dataSource.transaction(async (manager) => {
      await manager.query(
        `UPDATE papers SET status = $2, approved_version_id = $3, updated_at = now()
         WHERE id = $1`,
        [paperId, change.status, change.approvedVersionId],
      );
      await manager.query(
        `INSERT INTO paper_events (paper_id, type, by_id, by_name, by_email, note, version_number)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [paperId, change.event, by.id, by.name, by.email, change.note, change.versionNumber],
      );
    });
  }

  /**
   * The papers the caller can see, as links from their projects: every paper
   * of a conference they advise, and their own group's papers elsewhere.
   * `advisorId` is null for a caller who may not advise.
   */
  linksFor(advisorId: string | null, email: string, admin = false): Promise<PaperLinkDto[]> {
    return this.dataSource.query<PaperLinkDto[]>(
      `SELECT p.project_id AS "projectId", p.id AS "paperId", p.title AS "paperTitle", p.status,
         c.id AS "conferenceId", c.name AS "conferenceName", g.name AS "groupName"
       ${PAPER_FROM} JOIN conferences c ON c.id = p.conference_id
       WHERE $3::boolean OR ($1::uuid IS NOT NULL AND EXISTS(SELECT 1 FROM conference_reviewers r
         WHERE r.conference_id=c.id AND r.email=$2 AND r.active))
          OR EXISTS (SELECT 1 FROM conference_group_members m
                     WHERE m.group_id = p.group_id AND m.email = $2)
       ORDER BY p.updated_at DESC`,
      [advisorId, email, admin],
    );
  }
}

function groupBy<T>(rows: T[], key: (row: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const id = key(row);
    const list = groups.get(id);
    if (list) list.push(row);
    else groups.set(id, [row]);
  }
  return groups;
}
