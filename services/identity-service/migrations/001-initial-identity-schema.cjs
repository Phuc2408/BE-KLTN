module.exports = class InitialIdentitySchema1760000000000 {
  name = 'InitialIdentitySchema1760000000000';

  async up(queryRunner) {
    await queryRunner.query('CREATE EXTENSION IF NOT EXISTS pgcrypto');
    await queryRunner.query(`
      CREATE TABLE accounts (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        email varchar(254) NOT NULL UNIQUE,
        password_hash text NOT NULL,
        first_name varchar(60) NOT NULL,
        last_name varchar(60) NOT NULL DEFAULT '',
        role varchar(16) NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'admin')),
        status varchar(16) NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'banned')),
        banned_until timestamptz NULL,
        ban_reason varchar(500) NULL,
        last_login_at timestamptz NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      )
    `);
    await queryRunner.query(`
      CREATE TABLE refresh_sessions (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        family_id uuid NOT NULL,
        account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        token_hash char(64) NOT NULL UNIQUE,
        expires_at timestamptz NOT NULL,
        last_used_at timestamptz NULL,
        revoked_at timestamptz NULL,
        rotated_to_id uuid NULL REFERENCES refresh_sessions(id) ON DELETE SET NULL,
        ip_address varchar(64) NULL,
        user_agent varchar(500) NULL,
        created_at timestamptz NOT NULL DEFAULT now()
      )
    `);
    await queryRunner.query(
      'CREATE INDEX idx_refresh_sessions_account ON refresh_sessions(account_id)',
    );
    await queryRunner.query(
      'CREATE INDEX idx_refresh_sessions_family ON refresh_sessions(family_id)',
    );
    await queryRunner.query(`
      CREATE TABLE password_reset_tokens (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        token_hash char(64) NOT NULL UNIQUE,
        expires_at timestamptz NOT NULL,
        consumed_at timestamptz NULL,
        created_at timestamptz NOT NULL DEFAULT now()
      )
    `);
    await queryRunner.query(
      'CREATE INDEX idx_password_reset_account ON password_reset_tokens(account_id)',
    );
    await queryRunner.query(`
      CREATE TABLE audit_events (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        event_type varchar(100) NOT NULL,
        actor_account_id uuid NULL REFERENCES accounts(id) ON DELETE SET NULL,
        target_account_id uuid NULL REFERENCES accounts(id) ON DELETE SET NULL,
        request_id varchar(128) NULL,
        detail jsonb NOT NULL DEFAULT '{}'::jsonb,
        created_at timestamptz NOT NULL DEFAULT now()
      )
    `);
    await queryRunner.query(
      'CREATE INDEX idx_audit_events_target_created ON audit_events(target_account_id, created_at DESC)',
    );
  }

  async down(queryRunner) {
    await queryRunner.query('DROP TABLE IF EXISTS audit_events');
    await queryRunner.query('DROP TABLE IF EXISTS password_reset_tokens');
    await queryRunner.query('DROP TABLE IF EXISTS refresh_sessions');
    await queryRunner.query('DROP TABLE IF EXISTS accounts');
  }
};
