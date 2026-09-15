module.exports = class InitialProjectSchema1760000000000 {
  name = 'InitialProjectSchema1760000000000';

  async up(queryRunner) {
    await queryRunner.query('CREATE EXTENSION IF NOT EXISTS pgcrypto');
    await queryRunner.query(`
      CREATE TABLE projects (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        title varchar(160) NOT NULL,
        status varchar(16) NOT NULL DEFAULT 'active'
          CHECK (status IN ('active', 'archived', 'trashed')),
        main_node_id uuid NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      )
    `);
    // user_id is an identity-service account id; it cannot be a foreign key
    // because that table lives in another service's database.
    await queryRunner.query(`
      CREATE TABLE project_members (
        project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        user_id uuid NOT NULL,
        role varchar(16) NOT NULL CHECK (role IN ('owner', 'editor', 'viewer')),
        created_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (project_id, user_id)
      )
    `);
    await queryRunner.query('CREATE INDEX idx_project_members_user ON project_members(user_id)');
    await queryRunner.query(`
      CREATE TABLE project_nodes (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        parent_id uuid NULL REFERENCES project_nodes(id) ON DELETE CASCADE,
        name varchar(255) NOT NULL,
        type varchar(16) NOT NULL CHECK (type IN ('project', 'folder', 'file', 'asset')),
        content text NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      )
    `);
    // The root is the only node without a parent, one per project.
    await queryRunner.query(
      'CREATE UNIQUE INDEX uq_project_nodes_root ON project_nodes(project_id) WHERE parent_id IS NULL',
    );
    await queryRunner.query(
      'CREATE UNIQUE INDEX uq_project_nodes_sibling_name ON project_nodes(parent_id, name)',
    );
    await queryRunner.query(`
      ALTER TABLE projects
        ADD CONSTRAINT fk_projects_main_node
        FOREIGN KEY (main_node_id) REFERENCES project_nodes(id) ON DELETE SET NULL
    `);
  }

  async down(queryRunner) {
    await queryRunner.query('ALTER TABLE projects DROP CONSTRAINT IF EXISTS fk_projects_main_node');
    await queryRunner.query('DROP TABLE IF EXISTS project_nodes');
    await queryRunner.query('DROP TABLE IF EXISTS project_members');
    await queryRunner.query('DROP TABLE IF EXISTS projects');
  }
};
