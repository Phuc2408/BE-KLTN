module.exports = class AssetContentType1760000000004 {
  name = 'AssetContentType1760000000004';

  async up(queryRunner) {
    // Asset bytes live in object storage under the node id; the database keeps
    // the media type so downloads are served with it.
    await queryRunner.query('ALTER TABLE project_nodes ADD COLUMN content_type varchar(255) NULL');
  }

  async down(queryRunner) {
    await queryRunner.query('ALTER TABLE project_nodes DROP COLUMN content_type');
  }
};
