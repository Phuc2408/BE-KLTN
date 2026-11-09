import { BadRequestException, ValidationPipe, type ArgumentMetadata } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { TokenService } from '../../src/modules/auth/token.service';
import { FtisuChangePasswordRequestDto } from '../../src/modules/ftisu/dto/ftisu-change-password-request.dto';
import { FtisuLoginRequestDto } from '../../src/modules/ftisu/dto/ftisu-login-request.dto';
import { FtisuRegisterRequestDto } from '../../src/modules/ftisu/dto/ftisu-register-request.dto';
import { FtisuResetPasswordRequestDto } from '../../src/modules/ftisu/dto/ftisu-reset-password-request.dto';
import { FtisuStartQueryDto } from '../../src/modules/ftisu/dto/ftisu-start-query.dto';
import { ResolveFtisuSessionRequestDto } from '../../src/modules/ftisu/dto/resolve-ftisu-session-request.dto';
import type { FtisuProvider } from '../../src/modules/ftisu/ftisu.provider';
import type { FtisuRepository } from '../../src/modules/ftisu/ftisu.repository';
import { FtisuService } from '../../src/modules/ftisu/ftisu.service';

/** The options `main.ts` installs globally. */
const pipe = new ValidationPipe({
  transform: true,
  whitelist: true,
  forbidNonWhitelisted: true,
  stopAtFirstError: false,
});

const body = (metatype: ArgumentMetadata['metatype']): ArgumentMetadata => ({
  type: 'body',
  metatype,
});

// The exact fields FtisuDirectForm submits for a UIT-email registration.
const registration = {
  student_code: '22520001',
  full_name: 'Nguyễn Văn A',
  email_kind: 'UIT',
  password: 'correct-horse',
  confirm_password: 'correct-horse',
};

describe('FTISU request DTOs', () => {
  it('accept the registration form the frontend submits', async () => {
    await expect(pipe.transform(registration, body(FtisuRegisterRequestDto))).resolves.toEqual(
      expect.objectContaining(registration),
    );
  });

  it('require a personal email only for a PERSONAL registration', async () => {
    const personal = { ...registration, email_kind: 'PERSONAL' };
    await expect(pipe.transform(personal, body(FtisuRegisterRequestDto))).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(
      pipe.transform(
        { ...personal, personal_email: 'student@example.com' },
        body(FtisuRegisterRequestDto),
      ),
    ).resolves.toHaveProperty('personal_email', 'student@example.com');
  });

  it('reject unknown fields, short passwords and unknown email kinds', async () => {
    for (const input of [
      { ...registration, role: 'Admin' },
      { ...registration, password: 'short', confirm_password: 'short' },
      { ...registration, email_kind: 'OTHER' },
    ]) {
      await expect(pipe.transform(input, body(FtisuRegisterRequestDto))).rejects.toBeInstanceOf(
        BadRequestException,
      );
    }
    await expect(
      pipe.transform({ email: 'not-an-email', password: 'x' }, body(FtisuLoginRequestDto)),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      pipe.transform(
        { token: 't', new_password: 'short', confirm_password: 'short' },
        body(FtisuResetPasswordRequestDto),
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('accept a start request without a destination', async () => {
    await expect(
      pipe.transform({}, { type: 'query', metatype: FtisuStartQueryDto }),
    ).resolves.toBeInstanceOf(FtisuStartQueryDto);
  });

  it('let a resolve call without a token reach the session check, which answers 401', async () => {
    await expect(pipe.transform({}, body(ResolveFtisuSessionRequestDto))).resolves.toEqual({});
  });
});

describe('FTISU password confirmation', () => {
  const authRequest = jest.fn();
  const service = new FtisuService(
    { authRequest } as unknown as FtisuProvider,
    {} as FtisuRepository,
    {} as TokenService,
    {} as ConfigService,
  );

  beforeEach(() => authRequest.mockReset());

  it('rejects a mismatched confirmation before anything reaches FTISU', async () => {
    const mismatched = Object.assign(new FtisuRegisterRequestDto(), {
      ...registration,
      email_kind: 'UIT' as const,
      confirm_password: 'different-horse',
    });
    await expect(service.register(mismatched)).rejects.toHaveProperty('code', 'VALIDATION_FAILED');

    const change = Object.assign(new FtisuChangePasswordRequestDto(), {
      current_password: 'old-password',
      new_password: 'new-password',
      confirm_password: 'other-password',
    });
    await expect(service.changePassword('session', change)).rejects.toHaveProperty(
      'code',
      'VALIDATION_FAILED',
    );
    expect(authRequest).not.toHaveBeenCalled();
  });

  it('forwards only FTISU field names, leaving out an absent personal email', async () => {
    authRequest.mockResolvedValue({});
    await service.register(
      Object.assign(new FtisuRegisterRequestDto(), { ...registration, email_kind: 'UIT' as const }),
    );
    const [action, forwarded] = authRequest.mock.calls[0] as [string, Record<string, unknown>];
    expect(action).toBe('register');
    expect(JSON.parse(JSON.stringify(forwarded))).toEqual(registration);
  });
});
