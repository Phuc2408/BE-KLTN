export interface FtisuConfig {
  enabled: boolean;
  issuer: string;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  frontendUrl: string;
  encryptionKey: string;
  internalToken: string;
  directAuth: boolean;
  nodeEnv: string;
}

export function ftisuConfiguration(env: Record<string, unknown>): FtisuConfig {
  const text = (key: string, fallback = ''): string =>
    typeof env[key] === 'string' ? env[key].trim() : fallback;
  const flag = (key: string): boolean => {
    const value = text(key, 'false');
    if (!['true', 'false'].includes(value)) throw new Error(`${key} must be true or false`);
    return value === 'true';
  };
  const frontendUrl = text('FRONTEND_URL', 'http://localhost:5173').replace(/\/$/, '');
  const config: FtisuConfig = {
    enabled: flag('FTISU_ENABLED'),
    directAuth: flag('FTISU_DIRECT_AUTH_ENABLED'),
    issuer: text('FTISU_ISSUER', 'https://lms.ftisu.vn').replace(/\/$/, ''),
    clientId: text('FTISU_CLIENT_ID'),
    clientSecret: text('FTISU_CLIENT_SECRET'),
    redirectUri: text('FTISU_REDIRECT_URI', `${frontendUrl}/api/auth/ftisu/callback`),
    frontendUrl,
    encryptionKey: text('FTISU_TOKEN_ENCRYPTION_KEY'),
    internalToken: text('INTERNAL_API_TOKEN'),
    nodeEnv: text('NODE_ENV', 'development'),
  };
  if (config.enabled) {
    for (const key of ['clientId', 'clientSecret', 'internalToken'] as const) {
      if (!config[key]) throw new Error(`FTISU enabled but ${key} is missing`);
    }
    if (!/^[0-9a-f]{64}$/i.test(config.encryptionKey)) {
      throw new Error('FTISU_TOKEN_ENCRYPTION_KEY must be a 32-byte hex key');
    }
    for (const value of [config.issuer, config.frontendUrl, config.redirectUri]) {
      const url = new URL(value);
      const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
      if (
        url.username ||
        url.password ||
        url.hash ||
        (url.protocol !== 'https:' &&
          !(url.protocol === 'http:' && local && config.nodeEnv !== 'production'))
      ) {
        throw new Error('FTISU URLs require HTTPS (HTTP loopback is development-only)');
      }
    }
    if (
      new URL(config.redirectUri).origin !== new URL(frontendUrl).origin ||
      new URL(config.redirectUri).pathname !== '/api/auth/ftisu/callback' ||
      new URL(config.redirectUri).search
    ) {
      throw new Error('FTISU_REDIRECT_URI must be FRONTEND_URL + /api/auth/ftisu/callback');
    }
    if (new URL(config.issuer).pathname !== '/' || new URL(config.issuer).search) {
      throw new Error('FTISU_ISSUER must be an origin');
    }
  }
  return config;
}
