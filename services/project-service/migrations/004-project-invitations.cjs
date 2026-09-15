module.exports = class ProjectInvitations1760000000003 {
  name = 'ProjectInvitations1760000000003';

  async up(queryRunner) {
    // Only a SHA-256 hash of the invitation token is stored; the raw token is
    // returned once, inside the invitation URL. "expired" is not stored: it is a
    // pending invitation whose expires_at has passed.
    await queryRunner.query(`
      CREATE TABLE project_invitations (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        email varchar(254) NOT NULL,
        role varchar(16) NOT NULL CHECK (role IN ('editor', 'viewer')),
        status varchar(16) NOT NULL DEFAULT 'pending'
          CHECK (status IN ('pending', 'accepted', 'declined', 'revoked')),
        token_hash char(64) NOT NULL UNIQUE,
        invited_by uuid NOT NULL,
        invited_by_name varchar(121) NOT NULL DEFAULT '',
        expires_at timestamptz NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now()
      )
    `);
    // At most one open invitation per email; inviting again re-sends it.
    await queryRunner.query(`
      CREATE UNIQUE INDEX uq_project_invitations_pending
        ON project_invitations(project_id, email) WHERE status = 'pending'
    `);
  }

  async down(queryRunner) {
    await queryRunner.query('DROP TABLE IF EXISTS project_invitations');
  }
};
