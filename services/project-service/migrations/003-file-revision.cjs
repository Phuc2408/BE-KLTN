module.exports = class FileRevision1760000000002 {
  name = 'FileRevision1760000000002';

  async up(queryRunner) {
    // Incremented on every save; a save based on an older revision is rejected
    // so two editors cannot silently overwrite each other.
    await queryRunner.query(
      'ALTER TABLE project_nodes ADD COLUMN revision integer NOT NULL DEFAULT 0',
    );
  }

  async down(queryRunner) {
    await queryRunner.query('ALTER TABLE project_nodes DROP COLUMN revision');
  }
};
