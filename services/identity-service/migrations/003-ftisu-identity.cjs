module.exports = class FtisuIdentity1794096000000 {
  name = 'FtisuIdentity1794096000000';

  async up(queryRunner) {
    await queryRunner.query(`ALTER TABLE accounts
      ADD COLUMN auth_provider varchar(16) NOT NULL DEFAULT 'local',
      ADD COLUMN ftisu_issuer text,
      ADD COLUMN ftisu_subject text,
      ADD COLUMN ftisu_roles jsonb NOT NULL DEFAULT '[]'::jsonb`);
    await queryRunner.query(`CREATE UNIQUE INDEX uq_accounts_ftisu_identity
      ON accounts(ftisu_issuer, ftisu_subject) WHERE ftisu_subject IS NOT NULL`);
    await queryRunner.query(`CREATE TABLE ftisu_sessions (
      id uuid PRIMARY KEY,
      token_hash varchar(64) NOT NULL UNIQUE,
      account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      encrypted_tokens text NOT NULL,
      expires_at timestamptz NOT NULL,
      revoked_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now()
    )`);
    await queryRunner.query('CREATE INDEX idx_ftisu_sessions_account ON ftisu_sessions(account_id)');
  }

  async down(queryRunner) {
    await queryRunner.query('DROP TABLE ftisu_sessions');
    await queryRunner.query('DROP INDEX uq_accounts_ftisu_identity');
    await queryRunner.query(`ALTER TABLE accounts DROP COLUMN auth_provider,
      DROP COLUMN ftisu_issuer, DROP COLUMN ftisu_subject, DROP COLUMN ftisu_roles`);
  }
};
