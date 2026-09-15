import { decodeAuditCursor, encodeAuditCursor } from '../../src/modules/admin/audit-cursor';

describe('audit cursor', () => {
  const cursor = {
    createdAt: '2026-09-13T10:20:30.400900Z',
    id: '2f1b1c58-3a1c-4f3e-9b9a-1d2c3e4f5a6b',
  };

  const encode = (raw: string): string => Buffer.from(raw).toString('base64url');

  it('round-trips a keyset position without losing microseconds', () => {
    expect(decodeAuditCursor(encodeAuditCursor(cursor))).toEqual(cursor);
  });

  it('produces a url-safe opaque value', () => {
    expect(encodeAuditCursor(cursor)).toMatch(/^[A-Za-z0-9_-]+$/);
  });

  it('normalizes an uppercased id', () => {
    const decoded = decodeAuditCursor(encode(`${cursor.createdAt}|${cursor.id.toUpperCase()}`));

    expect(decoded?.id).toBe(cursor.id);
  });

  it.each([
    ['not base64 at all', '!!!!'],
    ['a missing separator', encode('no-separator')],
    ['an unparsable timestamp', encode(`nonsense|${cursor.id}`)],
    ['an impossible calendar date', encode(`2026-13-45T10:20:30.400900Z|${cursor.id}`)],
    // A millisecond cursor would resume past rows in the same millisecond.
    ['a millisecond-precision timestamp', encode(`2026-09-13T10:20:30.400Z|${cursor.id}`)],
    ['a timestamp without a UTC designator', encode(`2026-09-13T10:20:30.400900|${cursor.id}`)],
    ['a non-uuid id', encode(`${cursor.createdAt}|../../etc`)],
  ])('rejects %s', (_case, value) => {
    expect(decodeAuditCursor(value)).toBeNull();
  });
});
