module.exports = class Conferences1760000000006 {
  name = 'Conferences1760000000006';

  async up(queryRunner) {
    // The creator is the conference's advisor; everyone else in it is a student,
    // known by email so they can be added before they have an account.
    await queryRunner.query(`
      CREATE TABLE conferences (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        name varchar(200) NOT NULL,
        description text NOT NULL DEFAULT '',
        website varchar(500) NOT NULL DEFAULT '',
        deadline date NULL,
        max_pages integer NULL CHECK (max_pages > 0),
        template_id varchar(64) NOT NULL,
        template_name varchar(120) NOT NULL,
        template_content text NOT NULL DEFAULT '',
        invite_code varchar(32) NOT NULL UNIQUE,
        advisor_id uuid NOT NULL,
        advisor_name varchar(121) NOT NULL DEFAULT '',
        advisor_email varchar(254) NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now()
      )
    `);
    await queryRunner.query('CREATE INDEX ix_conferences_advisor ON conferences(advisor_id)');
    await queryRunner.query(`
      CREATE TABLE conference_members (
        conference_id uuid NOT NULL REFERENCES conferences(id) ON DELETE CASCADE,
        email varchar(254) NOT NULL,
        created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        PRIMARY KEY (conference_id, email)
      )
    `);
    await queryRunner.query(
      'CREATE INDEX ix_conference_members_email ON conference_members(email)',
    );

    await queryRunner.query(`
      CREATE TABLE conference_groups (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        conference_id uuid NOT NULL REFERENCES conferences(id) ON DELETE CASCADE,
        name varchar(120) NOT NULL,
        invite_code varchar(32) NOT NULL UNIQUE,
        created_at timestamptz NOT NULL DEFAULT now()
      )
    `);
    await queryRunner.query(
      'CREATE UNIQUE INDEX uq_conference_groups_name ON conference_groups(conference_id, lower(name))',
    );
    // A student is in at most one group per conference, and only while they are
    // in the conference: leaving it takes them out of their group too.
    await queryRunner.query(`
      CREATE TABLE conference_group_members (
        group_id uuid NOT NULL REFERENCES conference_groups(id) ON DELETE CASCADE,
        conference_id uuid NOT NULL,
        email varchar(254) NOT NULL,
        created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        PRIMARY KEY (group_id, email),
        UNIQUE (conference_id, email),
        FOREIGN KEY (conference_id, email)
          REFERENCES conference_members(conference_id, email) ON DELETE CASCADE
      )
    `);

    // A paper is one project of a group; deleting the project takes the paper with it.
    await queryRunner.query(`
      CREATE TABLE papers (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        conference_id uuid NOT NULL REFERENCES conferences(id) ON DELETE CASCADE,
        group_id uuid NOT NULL REFERENCES conference_groups(id),
        project_id uuid NOT NULL UNIQUE REFERENCES projects(id) ON DELETE CASCADE,
        title varchar(300) NOT NULL,
        status varchar(24) NOT NULL DEFAULT 'draft'
          CHECK (status IN ('draft', 'submitted', 'changes_requested', 'approved', 'completed')),
        approved_version_id uuid NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      )
    `);
    await queryRunner.query('CREATE INDEX ix_papers_conference ON papers(conference_id)');
    await queryRunner.query('CREATE INDEX ix_papers_group ON papers(group_id)');

    // The PDF bytes live in object storage under the version id.
    await queryRunner.query(`
      CREATE TABLE paper_versions (
        id uuid PRIMARY KEY,
        paper_id uuid NOT NULL REFERENCES papers(id) ON DELETE CASCADE,
        number integer NOT NULL,
        file_name varchar(255) NOT NULL,
        size integer NOT NULL,
        page_count integer NULL,
        note text NOT NULL DEFAULT '',
        submitted_by_id uuid NOT NULL,
        submitted_by_name varchar(121) NOT NULL DEFAULT '',
        submitted_by_email varchar(254) NOT NULL,
        submitted_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE (paper_id, number)
      )
    `);
    await queryRunner.query(`
      ALTER TABLE papers ADD CONSTRAINT fk_papers_approved_version
        FOREIGN KEY (approved_version_id) REFERENCES paper_versions(id) ON DELETE SET NULL
    `);

    // A comment is pinned at (x, y), fractions of the page's width and height.
    await queryRunner.query(`
      CREATE TABLE paper_comments (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        paper_id uuid NOT NULL REFERENCES papers(id) ON DELETE CASCADE,
        version_id uuid NOT NULL REFERENCES paper_versions(id) ON DELETE CASCADE,
        page integer NOT NULL CHECK (page > 0),
        x double precision NOT NULL CHECK (x BETWEEN 0 AND 1),
        y double precision NOT NULL CHECK (y BETWEEN 0 AND 1),
        text text NOT NULL DEFAULT '',
        author_id uuid NOT NULL,
        author_name varchar(121) NOT NULL DEFAULT '',
        author_email varchar(254) NOT NULL,
        author_role varchar(16) NOT NULL CHECK (author_role IN ('advisor', 'student')),
        resolved boolean NOT NULL DEFAULT false,
        created_at timestamptz NOT NULL DEFAULT clock_timestamp()
      )
    `);
    await queryRunner.query('CREATE INDEX ix_paper_comments_paper ON paper_comments(paper_id)');
    // The image bytes live in object storage under the attachment id.
    await queryRunner.query(`
      CREATE TABLE paper_comment_attachments (
        id uuid PRIMARY KEY,
        comment_id uuid NOT NULL REFERENCES paper_comments(id) ON DELETE CASCADE,
        position integer NOT NULL,
        name varchar(255) NOT NULL,
        mime_type varchar(100) NOT NULL,
        size integer NOT NULL
      )
    `);
    await queryRunner.query(
      'CREATE INDEX ix_paper_comment_attachments_comment ON paper_comment_attachments(comment_id)',
    );

    await queryRunner.query(`
      CREATE TABLE paper_events (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        paper_id uuid NOT NULL REFERENCES papers(id) ON DELETE CASCADE,
        type varchar(24) NOT NULL
          CHECK (type IN ('created', 'submitted', 'changes_requested', 'approved', 'completed')),
        by_id uuid NOT NULL,
        by_name varchar(121) NOT NULL DEFAULT '',
        by_email varchar(254) NOT NULL,
        note text NOT NULL DEFAULT '',
        version_number integer NULL,
        at timestamptz NOT NULL DEFAULT clock_timestamp()
      )
    `);
    await queryRunner.query('CREATE INDEX ix_paper_events_paper ON paper_events(paper_id, at)');

    // In-app notices, addressed by email like conference membership.
    await queryRunner.query(`
      CREATE TABLE notifications (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        recipient_email varchar(254) NOT NULL,
        title varchar(300) NOT NULL,
        body text NOT NULL DEFAULT '',
        href varchar(500) NOT NULL DEFAULT '',
        read boolean NOT NULL DEFAULT false,
        created_at timestamptz NOT NULL DEFAULT clock_timestamp()
      )
    `);
    await queryRunner.query(
      'CREATE INDEX ix_notifications_recipient ON notifications(recipient_email, created_at DESC)',
    );
  }

  async down(queryRunner) {
    await queryRunner.query('DROP TABLE IF EXISTS notifications');
    await queryRunner.query('DROP TABLE IF EXISTS paper_events');
    await queryRunner.query('DROP TABLE IF EXISTS paper_comment_attachments');
    await queryRunner.query('DROP TABLE IF EXISTS paper_comments');
    await queryRunner.query(
      'ALTER TABLE IF EXISTS papers DROP CONSTRAINT IF EXISTS fk_papers_approved_version',
    );
    await queryRunner.query('DROP TABLE IF EXISTS paper_versions');
    await queryRunner.query('DROP TABLE IF EXISTS papers');
    await queryRunner.query('DROP TABLE IF EXISTS conference_group_members');
    await queryRunner.query('DROP TABLE IF EXISTS conference_groups');
    await queryRunner.query('DROP TABLE IF EXISTS conference_members');
    await queryRunner.query('DROP TABLE IF EXISTS conferences');
  }
};
