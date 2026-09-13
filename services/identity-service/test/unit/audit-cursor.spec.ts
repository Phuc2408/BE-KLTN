import {
  decodeAuditCursor,
  encodeAuditCursor,
} from '../../src/modules/admin/audit-cursor';

describe('audit cursor', () => {
  const cursor = {
    createdAt: new Date('2026-09-13T10:20:30.400Z'),
    id: '2f1b1c58-3a1c-4f3e-9b9a-1d2c3e4f5a6b',
  };

  it('round-trips a keyset position', () => {
    const decoded = decodeAuditCursor(encodeAuditCursor(cursor));

    expect(decoded?.id).toBe(cursor.id);
    expect(decoded?.createdAt.toISOString()).toBe(cursor.createdAt.toISOString());
  });

  it('produces a url-safe opaque value', () => {
    expect(encodeAuditCursor(cursor)).toMatch(/^[A-Za-z0-9_-]+$/);
  });

  it.each([
    ['not base64 at all', '!!!!'],
    ['a missing separator', Buffer.from('no-separator').toString('base64url')],
    ['an unparsable timestamp', Buffer.from(`nonsense|${cursor.id}`).toString('base64url')],
    [
      'a non-uuid id',
      Buffer.from(`${cursor.createdAt.toISOString()}|../../etc`).toString('base64url'),
    ],
  ])('rejects %s', (_case, value) => {
    expect(decodeAuditCursor(value)).toBeNull();
  });
});
