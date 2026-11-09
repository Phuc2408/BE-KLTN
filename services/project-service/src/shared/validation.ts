import { Transform } from 'class-transformer';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * Ids are opaque strings in the contract. A malformed id is answered like an
 * unknown one and must not reach Postgres, which rejects it as invalid uuid input.
 */
export function isUuid(value: string): boolean {
  return UUID_PATTERN.test(value);
}

/** Trims surrounding whitespace from a string field before it is validated. */
export function Trim(): PropertyDecorator {
  return Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  );
}

/** Trims and lowercases an email so it matches the stored, normalized form. */
export function NormalizeEmail(): PropertyDecorator {
  return Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim().toLowerCase() : value,
  );
}
