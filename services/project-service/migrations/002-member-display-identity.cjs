module.exports = class MemberDisplayIdentity1760000000001 {
  name = 'MemberDisplayIdentity1760000000001';

  async up(queryRunner) {
    // Copied from the access token when the user becomes a member. Names live in
    // identity-service, so this is a snapshot and does not follow profile edits.
    await queryRunner.query(`
      ALTER TABLE project_members
        ADD COLUMN name varchar(121) NOT NULL DEFAULT '',
        ADD COLUMN email varchar(254) NOT NULL DEFAULT ''
    `);
    // Listing joins the owner's row, so a project must never have two owners.
    await queryRunner.query(
      `CREATE UNIQUE INDEX uq_project_members_owner ON project_members(project_id) WHERE role = 'owner'`,
    );
  }

  async down(queryRunner) {
    await queryRunner.query('DROP INDEX IF EXISTS uq_project_members_owner');
    await queryRunner.query('ALTER TABLE project_members DROP COLUMN email, DROP COLUMN name');
  }
};
