module.exports = class LatestCompileResult1760000000005 {
  name = 'LatestCompileResult1760000000005';

  async up(queryRunner) {
    // compile-service owns job history; the project keeps only what the editor
    // shows on open: the newest finished job, its error if it failed, and the
    // newest job that produced a PDF, which survives a later failed build.
    await queryRunner.query(`
      ALTER TABLE projects
        ADD COLUMN last_compile_job_id uuid NULL,
        ADD COLUMN last_compiled_at timestamptz NULL,
        ADD COLUMN last_compile_error text NULL,
        ADD COLUMN last_pdf_job_id uuid NULL
    `);
  }

  async down(queryRunner) {
    await queryRunner.query(`
      ALTER TABLE projects
        DROP COLUMN last_pdf_job_id,
        DROP COLUMN last_compile_error,
        DROP COLUMN last_compiled_at,
        DROP COLUMN last_compile_job_id
    `);
  }
};
