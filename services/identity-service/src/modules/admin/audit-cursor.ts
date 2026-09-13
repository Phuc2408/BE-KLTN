import type { AuditCursor } from './admin.repository';
import { isUuid } from '../../shared/validation';

/**
 * Keyset pagination over `(created_at, id)`. The cursor is opaque to clients so
 * the ordering columns can change without becoming a public contract.
 */
export function encodeAuditCursor(cursor: AuditCursor): string {
  return Buffer.from(`${cursor.createdAt.toISOString()}|${cursor.id}`, 'utf8').toString('base64url');
}

export function decodeAuditCursor(value: string): AuditCursor | null {
  const decoded = Buffer.from(value, 'base64url').toString('utf8');
  const separator = decoded.indexOf('|');
  if (separator < 0) return null;

  const createdAt = new Date(decoded.slice(0, separator));
  const id = decoded.slice(separator + 1);
  if (Number.isNaN(createdAt.getTime()) || !isUuid(id)) return null;

  return { createdAt, id };
}
