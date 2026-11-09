import { ftisuConfiguration, type FtisuConfig } from '../../modules/ftisu/ftisu.config';

export interface Environment {
  ftisu: FtisuConfig;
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
  boolean(config, 'DATABASE_SSL', false);
  boolean(config, 'RETURN_PASSWORD_RESET_URL', false);
  ftisuConfiguration(config);

  return config;
}

export function configuration(): Environment {
  return {
    ftisu: ftisuConfiguration(process.env),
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
