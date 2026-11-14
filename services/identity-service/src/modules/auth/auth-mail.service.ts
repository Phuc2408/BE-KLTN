import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createTransport } from 'nodemailer';

/** Central FTISU handles its own email. This delivers local-provider recovery. */
@Injectable()
export class AuthMailService {
  constructor(private readonly config: ConfigService) {}

  configured(): boolean {
    return Boolean(this.config.get<string>('mail.host'));
  }

  async sendPasswordReset(email: string, resetUrl: string): Promise<void> {
    const transport = createTransport({
      host: this.config.getOrThrow<string>('mail.host'),
      port: this.config.get<number>('mail.port') ?? 587,
      secure: this.config.get<boolean>('mail.secure') ?? false,
      requireTLS: this.config.get<string>('nodeEnv') === 'production',
      ...(this.config.get<string>('mail.user')
        ? {
            auth: {
              user: this.config.get<string>('mail.user'),
              pass: this.config.get<string>('mail.password'),
            },
          }
        : {}),
      connectionTimeout: 5000,
      greetingTimeout: 5000,
      socketTimeout: 10000,
      logger: false,
      debug: false,
      disableFileAccess: true,
      disableUrlAccess: true,
    });
    try {
      await transport.sendMail({
        from: this.config.get<string>('mail.from') ?? 'AIO <noreply@localhost>',
        to: email,
        subject: 'Đặt lại mật khẩu AIO',
        text: `Bạn đã yêu cầu đặt lại mật khẩu AIO. Mở liên kết dùng một lần:\n\n${resetUrl}\n\nNếu bạn không yêu cầu, hãy bỏ qua email này.`,
      });
    } finally {
      transport.close();
    }
  }
}
