module.exports = class ReviewWorkflow1794614400001 {
  name = 'ReviewWorkflow1794614400001';
  async up(q) {
    // Keep legacy creator columns and all IDs/history; assignment is independent.
    await q.query(`CREATE TABLE conference_reviewers (
      conference_id uuid NOT NULL REFERENCES conferences(id) ON DELETE CASCADE,
      email varchar(254) NOT NULL, account_id uuid NULL, name varchar(121) NOT NULL DEFAULT '',
      active boolean NOT NULL DEFAULT true, assigned_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY(conference_id,email))`);
    await q.query(`INSERT INTO conference_reviewers(conference_id,email,account_id,name)
      SELECT id,lower(advisor_email),advisor_id,advisor_name FROM conferences`);
    await q.query(
      'CREATE INDEX ix_conference_reviewers_email ON conference_reviewers(email) WHERE active',
    );
    await q.query(
      'ALTER TABLE paper_versions ADD CONSTRAINT uq_paper_version_owner UNIQUE(paper_id,id)',
    );
    await q.query(`CREATE TABLE paper_review_decisions (
      paper_id uuid NOT NULL REFERENCES papers(id) ON DELETE CASCADE,
      version_id uuid NOT NULL, reviewer_email varchar(254) NOT NULL,
      reviewer_id uuid NOT NULL, reviewer_name varchar(121) NOT NULL DEFAULT '',
      decision varchar(24) NOT NULL CHECK(decision IN ('approved','changes_requested')),
      note text NOT NULL DEFAULT '', decided_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY(paper_id,version_id,reviewer_email),
      FOREIGN KEY(paper_id,version_id) REFERENCES paper_versions(paper_id,id) ON DELETE CASCADE)`);
    await q.query(`INSERT INTO paper_review_decisions
      (paper_id,version_id,reviewer_email,reviewer_id,reviewer_name,decision,decided_at)
      SELECT p.id,v.id,lower(c.advisor_email),c.advisor_id,c.advisor_name,
        CASE WHEN p.status='changes_requested' THEN 'changes_requested' ELSE 'approved' END,p.updated_at
      FROM papers p JOIN conferences c ON c.id=p.conference_id
      JOIN LATERAL (SELECT id FROM paper_versions WHERE paper_id=p.id
        AND (id=p.approved_version_id OR p.status='changes_requested') ORDER BY number DESC LIMIT 1) v ON true
      WHERE p.status IN ('approved','completed','changes_requested')`);
    await q.query(`CREATE TABLE paper_external_submissions (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      paper_id uuid NOT NULL REFERENCES papers(id) ON DELETE CASCADE,
      version_id uuid NOT NULL, submitted_by_id uuid NOT NULL,
      submitted_by_email varchar(254) NOT NULL, submitted_by_name varchar(121) NOT NULL DEFAULT '',
      confirmed_at timestamptz NOT NULL DEFAULT now(), UNIQUE(paper_id,version_id),
      FOREIGN KEY(paper_id,version_id) REFERENCES paper_versions(paper_id,id) ON DELETE CASCADE)`);
    // Old completed meant downloaded, which is not evidence of external submission.
    await q.query("UPDATE papers SET status='approved' WHERE status='completed'");
    await q.query('ALTER TABLE paper_events DROP CONSTRAINT paper_events_type_check');
    await q.query(`ALTER TABLE paper_events ADD CONSTRAINT paper_events_type_check
      CHECK(type IN ('created','submitted','changes_requested','approved','completed','legacy_downloaded'))`);
    await q.query(`UPDATE paper_events SET note=concat_ws(' ',nullif(note,''),
      '(Dấu hoàn tất cũ: tải PDF; chưa xác nhận nộp bên ngoài.)'),type='legacy_downloaded' WHERE type='completed'`);
    await q.query(
      'ALTER TABLE paper_comments ADD COLUMN parent_id uuid NULL REFERENCES paper_comments(id) ON DELETE SET NULL',
    );

    // Callers use the same lock order: conference, then paper. The function also
    // takes those locks so assignment changes and decisions cannot race uploads.
    await q.query(`CREATE FUNCTION recompute_paper_review(target uuid) RETURNS void
      LANGUAGE plpgsql AS $$
      DECLARE cid uuid; current_version uuid; reviewer_count integer;
        approved_count integer; changes_count integer; next_status text;
      BEGIN
        SELECT conference_id INTO cid FROM papers WHERE id=target;
        IF cid IS NULL THEN RETURN; END IF;
        PERFORM 1 FROM conferences WHERE id=cid FOR UPDATE;
        PERFORM 1 FROM papers WHERE id=target FOR UPDATE;
        SELECT id INTO current_version FROM paper_versions WHERE paper_id=target ORDER BY number DESC LIMIT 1;
        IF current_version IS NULL THEN
          UPDATE papers SET status='draft',approved_version_id=NULL WHERE id=target;
          RETURN;
        END IF;
        SELECT count(*),count(*) FILTER(WHERE d.decision='approved'),
          count(*) FILTER(WHERE d.decision='changes_requested')
          INTO reviewer_count,approved_count,changes_count
          FROM conference_reviewers r LEFT JOIN paper_review_decisions d
            ON d.paper_id=target AND d.version_id=current_version AND d.reviewer_email=r.email
              AND d.reviewer_id=r.account_id
          WHERE r.conference_id=cid AND r.active;
        IF reviewer_count>0 AND approved_count=reviewer_count THEN
          next_status := CASE WHEN EXISTS(SELECT 1 FROM paper_external_submissions
            WHERE paper_id=target AND version_id=current_version) THEN 'completed' ELSE 'approved' END;
        ELSE
          next_status := CASE WHEN changes_count>0 THEN 'changes_requested' ELSE 'submitted' END;
        END IF;
        UPDATE papers SET status=next_status,
          approved_version_id=CASE WHEN next_status IN ('approved','completed') THEN current_version ELSE NULL END,
          updated_at=now() WHERE id=target;
      END $$`);
  }
  async down(q) {
    await q.query('DROP FUNCTION recompute_paper_review(uuid)');
    await q.query('ALTER TABLE paper_comments DROP COLUMN parent_id');
    await q.query('DROP TABLE paper_external_submissions');
    await q.query('DROP TABLE paper_review_decisions');
    await q.query('ALTER TABLE paper_versions DROP CONSTRAINT uq_paper_version_owner');
    await q.query('DROP TABLE conference_reviewers');
    await q.query("UPDATE paper_events SET type='completed' WHERE type='legacy_downloaded'");
    await q.query('ALTER TABLE paper_events DROP CONSTRAINT paper_events_type_check');
    await q.query(`ALTER TABLE paper_events ADD CONSTRAINT paper_events_type_check
      CHECK(type IN ('created','submitted','changes_requested','approved','completed'))`);
  }
};
