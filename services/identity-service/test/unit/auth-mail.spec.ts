import { createServer, type Server } from 'node:net';
import type { AddressInfo } from 'node:net';
import { ConfigService } from '@nestjs/config';
import { AuthMailService } from '../../src/modules/auth/auth-mail.service';

describe('Local recovery SMTP delivery', () => {
  let server: Server;
  let received = '';
  beforeAll(async () => {
    server = createServer((socket) => {
      let buffer = '',
        data = false;
      socket.write('220 isolated-test ESMTP\r\n');
      socket.on('data', (chunk) => {
        buffer += chunk.toString();
        while (buffer.includes('\r\n')) {
          const end = buffer.indexOf('\r\n'),
            line = buffer.slice(0, end);
          buffer = buffer.slice(end + 2);
          if (data && line !== '.') {
            received += `${line}\n`;
            continue;
          }
          if (data) {
            data = false;
            socket.write('250 accepted\r\n');
          } else if (line.startsWith('EHLO')) socket.write('250 isolated-test\r\n');
          else if (line === 'DATA') {
            data = true;
            socket.write('354 continue\r\n');
          } else if (line === 'QUIT') socket.end('221 bye\r\n');
          else socket.write('250 ok\r\n');
        }
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  });
  afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));
  it('delivers the one-use link to the recipient using the configured SMTP transport', async () => {
    const service = new AuthMailService(
      new ConfigService({
        nodeEnv: 'test',
        mail: {
          host: '127.0.0.1',
          port: (server.address() as AddressInfo).port,
          secure: false,
          from: 'AIO <noreply@example.com>',
        },
      }),
    );
    expect(service.configured()).toBe(true);
    await service.sendPasswordReset(
      'student@example.com',
      'http://localhost:5173/auth/reset-password/test-one-use-token',
    );
    const decoded = received
      .replace(/=\n/g, '')
      .replace(/=([0-9A-F]{2})/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));
    expect(decoded).toContain('To: student@example.com');
    expect(decoded).toContain('http://localhost:5173/auth/reset-password/test-one-use-token');
    expect(decoded).not.toContain('refresh_token');
  });
});
