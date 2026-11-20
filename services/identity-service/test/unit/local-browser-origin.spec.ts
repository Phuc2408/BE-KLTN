import { ConfigService } from '@nestjs/config';
import { AuthRepository } from '../../src/modules/auth/auth.repository';
import { AuthService } from '../../src/modules/auth/auth.service';
import { LocalBrowserSessionService } from '../../src/modules/auth/local-browser-session.service';
import { TokenService } from '../../src/modules/auth/token.service';

const frontend = 'http://localhost:5173';
const publicOrigin = 'https://aio-preview.ngrok-free.app';
const service = (corsOrigins?: string[]): LocalBrowserSessionService =>
  new LocalBrowserSessionService(
    {} as AuthRepository,
    {} as AuthService,
    {} as TokenService,
    new ConfigService({ frontendUrl: frontend, ...(corsOrigins ? { corsOrigins } : {}) }),
  );

describe('local browser-session origin allowlist', () => {
  it('allows the primary frontend when no extra origins are configured', () => {
    expect(() => service().assertOrigin(frontend)).not.toThrow();
    expect(() => service().assertOrigin(publicOrigin)).toThrow();
  });

  it('allows the explicitly configured public frontend while keeping localhost working', () => {
    const sessions = service([publicOrigin]);
    expect(() => sessions.assertOrigin(frontend)).not.toThrow();
    expect(() => sessions.assertOrigin(publicOrigin)).not.toThrow();
  });

  it.each([
    undefined,
    '',
    'null',
    '*',
    'https://other.ngrok-free.app',
    'https://aio-preview.ngrok-free.app.evil.test',
    'https://aio-preview.ngrok-free.app/path',
    'https://aio-preview.ngrok-free.app#fragment',
    'http://aio-preview.ngrok-free.app',
    'http://[',
  ])('rejects untrusted or non-origin values: %s', (origin) => {
    expect(() => service([publicOrigin]).assertOrigin(origin)).toThrow(
      'The request must come from the AIO website.',
    );
  });

  it('does not turn wildcard configuration into wildcard CSRF access', () => {
    const sessions = service(['*', 'https://*.ngrok-free.app']);
    expect(() => sessions.assertOrigin(publicOrigin)).toThrow();
    expect(() => sessions.assertOrigin('*')).toThrow();
  });
});
