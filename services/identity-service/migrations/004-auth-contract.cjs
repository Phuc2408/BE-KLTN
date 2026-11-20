module.exports = class AuthContract1794614400000 {
  name = 'AuthContract1794614400000';
  async up(queryRunner) {
    await queryRunner.query(`ALTER TABLE accounts
      ADD COLUMN student_code varchar(120),
      ADD COLUMN identity_full_name text,
      ADD COLUMN identity_roles jsonb NOT NULL DEFAULT '["Student"]'::jsonb`);
    await queryRunner.query(`UPDATE accounts SET identity_roles =
      CASE WHEN auth_provider = 'ftisu' THEN ftisu_roles
           WHEN role = 'admin' THEN '["Admin"]'::jsonb ELSE '["Student"]'::jsonb END`);
    await queryRunner.query(`ALTER TABLE accounts ADD CONSTRAINT accounts_identity_roles_valid
      CHECK (jsonb_typeof(identity_roles) = 'array'
        AND identity_roles <@ '["Admin","Staff","Lecturer","Student"]'::jsonb)`);
    await queryRunner.query(`CREATE UNIQUE INDEX accounts_student_code_unique
      ON accounts(student_code) WHERE student_code IS NOT NULL`);
    await queryRunner.query(
      "ALTER TABLE refresh_sessions ADD COLUMN scope text NOT NULL DEFAULT 'openid profile email'",
    );
    await queryRunner.query(`CREATE TABLE local_browser_sessions (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), token_hash char(64) NOT NULL UNIQUE,
      account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, family_id uuid NOT NULL,
      scope text NOT NULL, expires_at timestamptz NOT NULL, revoked_at timestamptz NULL,
      created_at timestamptz NOT NULL DEFAULT now())`);
    await queryRunner.query(
      'CREATE INDEX ix_local_browser_sessions_account ON local_browser_sessions(account_id)',
    );
  }
  async down(queryRunner) {
    await queryRunner.query('DROP TABLE local_browser_sessions');
    await queryRunner.query('ALTER TABLE refresh_sessions DROP COLUMN scope');
    await queryRunner.query('DROP INDEX accounts_student_code_unique');
    await queryRunner.query('ALTER TABLE accounts DROP CONSTRAINT accounts_identity_roles_valid');
    await queryRunner.query(
      'ALTER TABLE accounts DROP COLUMN identity_roles, DROP COLUMN student_code, DROP COLUMN identity_full_name',
    );
  }
};
