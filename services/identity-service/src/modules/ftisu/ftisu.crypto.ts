import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';

export function seal(value: unknown, hexKey: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', Buffer.from(hexKey, 'hex'), iv);
  cipher.setAAD(Buffer.from('ftisu-session-v1'));
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64url');
}

export function unseal<T>(value: string, hexKey: string): T {
  const bytes = Buffer.from(value, 'base64url');
  if (bytes.length < 29) throw new Error('Invalid encrypted payload');
  const decipher = createDecipheriv(
    'aes-256-gcm',
    Buffer.from(hexKey, 'hex'),
    bytes.subarray(0, 12),
  );
  decipher.setAAD(Buffer.from('ftisu-session-v1'));
  decipher.setAuthTag(bytes.subarray(12, 28));
  return JSON.parse(
    Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString(),
  ) as T;
}

export const opaqueToken = (): string => randomBytes(32).toString('base64url');
export const tokenHash = (value: string): string =>
  createHash('sha256').update(value).digest('hex');
export const challenge = (value: string): string =>
  createHash('sha256').update(value).digest('base64url');

export function equalSecret(left: string, right: string): boolean {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && a.length > 0 && timingSafeEqual(a, b);
}

export function readCookie(header: string | undefined, name: string): string {
  const entries = (header ?? '').split(';').map((entry) => entry.trim());
  const values = entries.filter((entry) => entry.startsWith(`${name}=`));
  if (values.length !== 1) return '';
  return values[0].slice(name.length + 1);
}

export function safeNext(value: unknown, frontendUrl: string): string {
  if (
    typeof value !== 'string' ||
    value.length > 2048 ||
    !value.startsWith('/') ||
    value.includes('\\') ||
    /%2f|%5c|%00/i.test(value) ||
    [...value].some((character) => character.charCodeAt(0) <= 32) ||
    value.startsWith('//')
  )
    return '/dashboard';
  const url = new URL(value, frontendUrl);
  if (url.origin !== new URL(frontendUrl).origin || /^\/(api|auth)(\/|$)/.test(url.pathname))
    return '/dashboard';
  return `${url.pathname}${url.search}${url.hash}`;
}
