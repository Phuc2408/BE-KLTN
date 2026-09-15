import type { AuditCursor } from './admin.repository';
import { isUuid } from '../../shared/validation';

/** The exact form `AdminRepository` selects: UTC, microsecond precision. */
const CURSOR_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;

/**
 * Keyset pagination over `(created_at, id)`. The cursor is opaque to clients so
 * the ordering columns can change without becoming a public contract.
 */
export function encodeAuditCursor(cursor: AuditCursor): string {
  return Buffer.from(`${cursor.createdAt}|${cursor.id}`, 'utf8').toString('base64url');
}

/**
 * Rejects anything but the exact timestamp shape, including millisecond-only
 * cursors issued before microsecond precision was kept: resuming from one of
 * those would silently skip rows. A strict shape also keeps unparsable text
 * from reaching the `::timestamptz` cast and surfacing as a 500.
 */
export function decodeAuditCursor(value: string): AuditCursor | null {
  const decoded = Buffer.from(value, 'base64url').toString('utf8');
  const separator = decoded.indexOf('|');
  if (separator < 0) return null;

  const createdAt = decoded.slice(0, separator);
  const id = decoded.slice(separator + 1);
  if (!CURSOR_TIMESTAMP.test(createdAt) || Number.isNaN(Date.parse(createdAt))) return null;
  if (!isUuid(id)) return null;

  return { createdAt, id: id.toLowerCase() };
}
