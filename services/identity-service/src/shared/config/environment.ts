import { ftisuConfiguration, type FtisuConfig } from '../../modules/ftisu/ftisu.config';
import { readFileSync } from 'node:fs';

export interface Environment {
  ftisu: FtisuConfig;
  auth: {
    provider: 'local' | 'ftisu';
    clientId: string;
    clientSecret: string;
    uitEmailDomain: string;
    issuer: string;
    signingPrivateKey?: string;
  };
  mail: {
    host: string;
    port: number;
    secure: boolean;
    user: string;
    password: string;
    from: string;
  };
  nodeEnv: 'development' | 'test' | 'production';
  port: number;
  database: {
    host: string;
    port: number;
    name: string;
    user: string;
    password: string;
    ssl: boolean;
  };
  jwt: {
    accessSecret: string;
    accessTtlSeconds: number;
    refreshTtlDays: number;
    passwordResetTtlMinutes: number;
    issuer: string;
    audience: string;
  };
  frontendUrl: string;
  returnPasswordResetUrl: boolean;
  corsOrigins: string[];
  /** Proxies in front of the service whose X-Forwarded-For may be trusted. */
  trustProxyHops: number;
}

function required(config: Record<string, unknown>, name: string): string {
  const value = config[name];
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(`${name} is required`);
  }
  return value;
}

function integer(
  config: Record<string, unknown>,
  name: string,
  defaultValue: number,
  minimum = 1,
): number {
  const raw = config[name];
  const value = raw === undefined ? defaultValue : Number(raw);
  if (!Number.isInteger(value) || value < minimum) {
    throw new Error(`${name} must be an integer of at least ${minimum}`);
  }
  return value;
}

function boolean(config: Record<string, unknown>, name: string, defaultValue: boolean): boolean {
  const raw = config[name];
  if (raw === undefined) return defaultValue;
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  throw new Error(`${name} must be true or false`);
}

export function validateEnvironment(config: Record<string, unknown>): Record<string, unknown> {
  const rawNodeEnv = config.NODE_ENV;
  const nodeEnv = typeof rawNodeEnv === 'string' ? rawNodeEnv : 'development';
  if (!['development', 'test', 'production'].includes(nodeEnv)) {
    throw new Error('NODE_ENV must be development, test, or production');
  }

  const accessSecret = required(config, 'JWT_ACCESS_SECRET');
  if (accessSecret.length < 32) {
    throw new Error('JWT_ACCESS_SECRET must contain at least 32 characters');
  }

  required(config, 'DATABASE_HOST');
  required(config, 'DATABASE_NAME');
  required(config, 'DATABASE_USER');
  required(config, 'DATABASE_PASSWORD');
  required(config, 'JWT_ISSUER');
  required(config, 'JWT_AUDIENCE');
  required(config, 'FRONTEND_URL');

  integer(config, 'PORT', 3001);
  integer(config, 'DATABASE_PORT', 5432);
  integer(config, 'JWT_ACCESS_TTL_SECONDS', 900);
  integer(config, 'REFRESH_TOKEN_TTL_DAYS', 30);
  integer(config, 'PASSWORD_RESET_TTL_MINUTES', 30);
  integer(config, 'TRUST_PROXY_HOPS', 0, 0);
  if (integer(config, 'SMTP_PORT', 587) > 65535)
    throw new Error('SMTP_PORT must be a valid TCP port');
  boolean(config, 'SMTP_SECURE', false);
  if (
    config.LOCAL_AUTH_CLIENT_ID !== undefined &&
    (typeof config.LOCAL_AUTH_CLIENT_ID !== 'string' || !config.LOCAL_AUTH_CLIENT_ID.trim())
  ) {
    throw new Error('LOCAL_AUTH_CLIENT_ID must not be empty');
  }
  boolean(config, 'DATABASE_SSL', false);
  boolean(config, 'RETURN_PASSWORD_RESET_URL', false);
  const provider = config.AUTH_PROVIDER ?? 'local';
  if (!['local', 'ftisu'].includes(provider as string))
    throw new Error('AUTH_PROVIDER must be local or ftisu');
  const ftisu = ftisuConfiguration(config);
  if (provider === 'ftisu' && !ftisu.enabled)
    throw new Error('AUTH_PROVIDER=ftisu requires configured FTISU_ENABLED=true');
  if (
    config.LOCAL_AUTH_UIT_EMAIL_DOMAIN &&
    (typeof config.LOCAL_AUTH_UIT_EMAIL_DOMAIN !== 'string' ||
      !/^[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/.test(config.LOCAL_AUTH_UIT_EMAIL_DOMAIN))
  ) {
    throw new Error('LOCAL_AUTH_UIT_EMAIL_DOMAIN must be a domain without @');
  }

  return config;
}

export function configuration(): Environment {
  return {
    ftisu: ftisuConfiguration(process.env),
    auth: {
      provider: (process.env.AUTH_PROVIDER ?? 'local') as 'local' | 'ftisu',
      clientId: process.env.LOCAL_AUTH_CLIENT_ID ?? 'aio-local',
      clientSecret: process.env.LOCAL_AUTH_CLIENT_SECRET ?? '',
      uitEmailDomain: process.env.LOCAL_AUTH_UIT_EMAIL_DOMAIN ?? '',
      issuer: process.env.LOCAL_AUTH_ISSUER ?? process.env.FRONTEND_URL!,
      signingPrivateKey: process.env.LOCAL_AUTH_SIGNING_KEY_FILE
        ? readFileSync(process.env.LOCAL_AUTH_SIGNING_KEY_FILE, 'utf8')
        : process.env.LOCAL_AUTH_SIGNING_PRIVATE_KEY,
    },
    mail: {
      host: process.env.SMTP_HOST ?? '',
      port: Number(process.env.SMTP_PORT ?? 587),
      secure: process.env.SMTP_SECURE === 'true',
      user: process.env.SMTP_USER ?? '',
      password: process.env.SMTP_PASSWORD ?? '',
      from: process.env.SMTP_FROM ?? 'AIO <noreply@localhost>',
    },
    nodeEnv: (process.env.NODE_ENV ?? 'development') as Environment['nodeEnv'],
    port: Number(process.env.PORT ?? 3001),
    database: {
      host: process.env.DATABASE_HOST!,
      port: Number(process.env.DATABASE_PORT ?? 5432),
      name: process.env.DATABASE_NAME!,
      user: process.env.DATABASE_USER!,
      password: process.env.DATABASE_PASSWORD!,
      ssl: process.env.DATABASE_SSL === 'true',
    },
    jwt: {
      accessSecret: process.env.JWT_ACCESS_SECRET!,
      accessTtlSeconds: Number(process.env.JWT_ACCESS_TTL_SECONDS ?? 900),
      refreshTtlDays: Number(process.env.REFRESH_TOKEN_TTL_DAYS ?? 30),
      passwordResetTtlMinutes: Number(process.env.PASSWORD_RESET_TTL_MINUTES ?? 30),
      issuer: process.env.JWT_ISSUER!,
      audience: process.env.JWT_AUDIENCE!,
    },
    frontendUrl: process.env.FRONTEND_URL!,
    returnPasswordResetUrl: process.env.RETURN_PASSWORD_RESET_URL === 'true',
    corsOrigins: (process.env.CORS_ORIGINS ?? process.env.FRONTEND_URL ?? '')
      .split(',')
      .map((origin) => origin.trim())
      .filter(Boolean),
    trustProxyHops: Number(process.env.TRUST_PROXY_HOPS ?? 0),
  };
}
