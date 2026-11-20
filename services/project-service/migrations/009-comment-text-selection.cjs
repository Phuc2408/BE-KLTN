module.exports = class CommentTextSelection1794700800000 {
  name = 'CommentTextSelection1794700800000';
  async up(q) {
    await q.query('ALTER TABLE paper_comments ADD COLUMN selection jsonb NULL');
  }
  async down(q) {
    await q.query('ALTER TABLE paper_comments DROP COLUMN selection');
  }
};
