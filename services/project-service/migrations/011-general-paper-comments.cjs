module.exports = class GeneralPaperComments1795651200001 {
  name = 'GeneralPaperComments1795651200001';
  async up(q) {
    await q.query(`ALTER TABLE paper_comments
      ALTER COLUMN page DROP NOT NULL,
      ALTER COLUMN x DROP NOT NULL,
      ALTER COLUMN y DROP NOT NULL`);
    // A null anchor means the whole PDF version; never invent a page or pin.
    await q.query(`ALTER TABLE paper_comments ADD CONSTRAINT ck_paper_comment_anchor CHECK (
      (page IS NULL AND x IS NULL AND y IS NULL AND selection IS NULL) OR
      (page IS NOT NULL AND x IS NOT NULL AND y IS NOT NULL))`);
  }
  async down(q) {
    const general = await q.query('SELECT id FROM paper_comments WHERE page IS NULL LIMIT 1');
    if (general.length)
      throw new Error(
        'Cannot remove general-comment support while general comments exist. No comments were removed.',
      );
    await q.query('ALTER TABLE paper_comments DROP CONSTRAINT ck_paper_comment_anchor');
    await q.query(`ALTER TABLE paper_comments
      ALTER COLUMN page SET NOT NULL,
      ALTER COLUMN x SET NOT NULL,
      ALTER COLUMN y SET NOT NULL`);
  }
};
