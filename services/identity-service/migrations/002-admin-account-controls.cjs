module.exports = class AdminAccountControls1760100000000 {
  name = 'AdminAccountControls1760100000000';

  async up(queryRunner) {
    await queryRunner.query('ALTER TABLE accounts ADD COLUMN banned_at timestamptz NULL');
    await queryRunner.query(
      "UPDATE accounts SET banned_at = updated_at WHERE status = 'banned' AND banned_at IS NULL",
    );
    await queryRunner.query(
      'CREATE INDEX idx_accounts_status_role ON accounts(status, role)',
    );
    await queryRunner.query(
      'CREATE INDEX idx_audit_events_created_id ON audit_events(created_at DESC, id DESC)',
    );
  }

  async down(queryRunner) {
    await queryRunner.query('DROP INDEX IF EXISTS idx_audit_events_created_id');
    await queryRunner.query('DROP INDEX IF EXISTS idx_accounts_status_role');
    await queryRunner.query('ALTER TABLE accounts DROP COLUMN IF EXISTS banned_at');
  }
};
