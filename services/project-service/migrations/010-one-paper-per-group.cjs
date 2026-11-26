module.exports = class OnePaperPerGroup1795651200000 {
  name = 'OnePaperPerGroup1795651200000';
  async up(q) {
    // Refuse ambiguous legacy data rather than removing papers or their history.
    const duplicates = await q.query(
      'SELECT group_id FROM papers GROUP BY group_id HAVING count(*) > 1 LIMIT 1',
    );
    if (duplicates.length)
      throw new Error(
        'Cannot enforce one paper per group: existing groups have multiple papers. No papers were removed.',
      );
    await q.query('CREATE UNIQUE INDEX uq_papers_group ON papers(group_id)');
  }
  async down(q) {
    await q.query('DROP INDEX uq_papers_group');
  }
};
