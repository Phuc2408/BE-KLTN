export const normalizeEmail = (email: string): string => email.trim().toLowerCase();

/** Trimmed, lowercased and deduplicated; anything without an `@` is dropped. */
export function uniqueEmails(emails: readonly string[]): string[] {
  return Array.from(
    new Set(
      emails.map(normalizeEmail).filter((email) => email.includes('@') && email.length <= 254),
    ),
  );
}
