import { Transform } from 'class-transformer';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * Path parameters are opaque strings in the contract, so a malformed id must be
 * rejected before it reaches Postgres and raises an `invalid input for uuid`.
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
