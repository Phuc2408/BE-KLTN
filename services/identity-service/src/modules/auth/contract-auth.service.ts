import { timingSafeEqual } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { AccountOrmEntity } from '../../database/entities/account.orm-entity';
import { ApiException } from '../../shared/http/api-exception';
import type { ClientContext } from '../../shared/http/client-context';
import { AuthRepository } from './auth.repository';
import { AuthService } from './auth.service';
import {
  type ClientRequest,
  type ContractChangePasswordRequest,
  type ContractLoginRequest,
  type ContractLogoutRequest,
  type ContractRegisterRequest,
  type ContractVerifyRequest,
  type IdentityUser,
  type TokenSet,
  type AuthConfiguration,
  type ContractVerificationResult,
} from './dto/ftisu-contract.dto';
import { toIdentityUser } from './identity-user';
import { PasswordHasher } from './password-hasher';
import { TokenService } from './token.service';

const DEFAULT_SCOPE = 'openid profile email';

/** Local provider with FTISU's public wire contract; AIO UUIDs remain internal. */
@Injectable()
export class ContractAuthService {
  constructor(
    private readonly auth: AuthService,
    private readonly accounts: AuthRepository,
    private readonly tokens: TokenService,
    private readonly passwords: PasswordHasher,
    private readonly config: ConfigService,
  ) {}

  configuration(): AuthConfiguration {
    return {
      provider: this.config.get<string>('auth.provider') ?? 'local',
      local_client_id: this.clientId(),
      uit_email_enabled: Boolean(this.config.get<string>('auth.uitEmailDomain')),
    };
  }

  async login(
    input: ContractLoginRequest,
    authorization: string | undefined,
    context: ClientContext,
  ): Promise<TokenSet & { user: IdentityUser }> {
    this.assertClient(input, authorization);
    const scope = this.scope(input.scope);
    const login = await this.auth.login(input.email, input.password, context, scope);
    const account = await this.accounts.findAccountById(login.userId);
    if (!account)
      throw new ApiException('INVALID_CREDENTIALS', 'Email hoặc mật khẩu không đúng.', 401);
    return {
      ...(await this.tokenSet(login.accessToken, login.refreshToken)),
      user: this.user(account, scope),
    };
  }

  async refresh(
    input: ClientRequest & { refresh_token: string },
    authorization: string | undefined,
    context: ClientContext,
  ): Promise<TokenSet> {
    this.assertClient(input, authorization);
    const result = await this.auth.refresh(input.refresh_token, context);
    return this.tokenSet(result.accessToken, result.refreshToken);
  }

  async register(
    input: ContractRegisterRequest,
    authorization: string | undefined,
  ): Promise<{ message: string }> {
    this.assertClient(input, authorization);
    this.assertPasswords(input.password, input.confirm_password);
    const studentCode = input.student_code.trim();
    if (!studentCode)
      throw new ApiException('VALIDATION_ERROR', 'Mã sinh viên không được trống.', 400);
    let email = input.personal_email;
    if (input.email_kind === 'UIT') {
      const domain = this.config.get<string>('auth.uitEmailDomain');
      if (!domain)
        throw new ApiException(
          'UNAUTHORIZED_CLIENT',
          'Chưa cấu hình email UIT cho chế độ local. Hãy chọn email cá nhân.',
          403,
        );
      if (!/^[a-zA-Z0-9._-]+$/.test(studentCode))
        throw new ApiException('VALIDATION_ERROR', 'Mã sinh viên không hợp lệ.', 400);
      email = `${studentCode}@${domain}`;
    }
    await this.auth.register({
      email: email!,
      fullName: input.full_name,
      password: input.password,
      studentCode,
    });
    return { message: 'Đã tạo tài khoản sinh viên.' };
  }

  async logout(input: ContractLogoutRequest, authorization: string | undefined): Promise<void> {
    if (authorization?.startsWith('Bearer ')) {
      const token = authorization.slice(7);
      const account = await this.auth.authenticateAccessToken(token);
      if (account.authProvider !== 'local')
        throw new ApiException('INVALID_TOKEN', 'Hãy dùng phiên FTISU để đăng xuất.', 401);
      const claims = await this.tokens.verifyAccessToken(token);
      await this.accounts.revokeBySession(claims.sid, account.id);
      return;
    }
    if (!input.refresh_token || !input.client_id)
      throw new ApiException(
        'INVALID_REQUEST',
        'Cần access token hoặc refresh_token và client_id.',
        400,
      );
    this.assertClient(
      { client_id: input.client_id, client_secret: input.client_secret },
      authorization,
    );
    await this.accounts.revokeByRefreshToken(this.tokens.hashOpaqueToken(input.refresh_token));
  }

  async me(account: AccountOrmEntity, authorization: string): Promise<IdentityUser> {
    const claims = await this.tokens.verifyAccessToken(authorization.slice(7));
    return this.user(account, claims.scope ?? DEFAULT_SCOPE);
  }

  async verify(
    input: ContractVerifyRequest,
    authorization: string | undefined,
  ): Promise<ContractVerificationResult> {
    if (!authorization?.startsWith('Basic ') || !this.config.get<string>('auth.clientSecret')) {
      throw new ApiException(
        'UNAUTHORIZED_CLIENT',
        'Chỉ confidential client được kiểm tra token.',
        403,
      );
    }
    this.assertClient(
      { client_id: input.client_id ?? this.clientId(), client_secret: input.client_secret },
      authorization,
      true,
    );
    try {
      const claims = await this.tokens.verifyAccessToken(input.token);
      if (claims.client_id !== this.clientId()) return { active: false, status: 'invalid' };
      const account = await this.accounts.findAccountById(claims.sub);
      if (!account || account.authProvider !== 'local') return { active: false, status: 'invalid' };
      await this.auth.authenticateAccessToken(input.token);
      return {
        active: true,
        status: 'valid',
        token_type: 'access_token',
        client_id: this.clientId(),
        sub: claims.sub,
        scope: claims.scope ?? DEFAULT_SCOPE,
        exp: claims.exp,
        iat: claims.iat,
      };
    } catch (error) {
      return {
        active: false,
        status:
          error instanceof Error && error.name === 'TokenExpiredError'
            ? 'expired'
            : error instanceof ApiException
              ? 'revoked'
              : 'invalid',
      };
    }
  }

  async changePassword(
    account: AccountOrmEntity,
    input: ContractChangePasswordRequest,
    authorization: string,
  ): Promise<{ message: string }> {
    this.assertPasswords(input.new_password, input.confirm_password);
    if (account.authProvider !== 'local')
      throw new ApiException('UNAUTHORIZED_CLIENT', 'Mật khẩu được quản lý bởi FTISU.', 403);
    if (!(await this.passwords.verify(input.current_password, account.passwordHash))) {
      throw new ApiException('VALIDATION_ERROR', 'Mật khẩu hiện tại không đúng.', 400);
    }
    const claims = await this.tokens.verifyAccessToken(authorization.slice(7));
    if (
      !(await this.accounts.changePassword(
        account,
        claims.sid,
        await this.passwords.hash(input.new_password),
      ))
    ) {
      throw new ApiException(
        'INVALID_TOKEN',
        'Phiên hoặc mật khẩu đã thay đổi. Hãy đăng nhập lại.',
        401,
      );
    }
    return { message: 'Đã đổi mật khẩu; các phiên khác đã đăng xuất.' };
  }

  assertPasswords(password: string, confirmation: string): void {
    if (password !== confirmation)
      throw new ApiException('VALIDATION_ERROR', 'Mật khẩu xác nhận không khớp.', 400, {
        confirm_password: ['Mật khẩu xác nhận không khớp.'],
      });
  }

  private user(account: AccountOrmEntity, scope: string): IdentityUser {
    const value = toIdentityUser(account);
    const scopes = scope.split(' ');
    return {
      id: value.id,
      ...(scopes.includes('email') ? { email: value.email } : {}),
      ...(scopes.includes('profile') ? { full_name: value.full_name, roles: value.roles } : {}),
    };
  }

  private async tokenSet(access: string, refresh: string): Promise<TokenSet> {
    const claims = await this.tokens.verifyAccessToken(access);
    const account = await this.accounts.findAccountById(claims.sub);
    if (!account)
      throw new ApiException('INVALID_TOKEN', 'Không tìm thấy tài khoản của phiên.', 401);
    const publicToken = await this.tokens.issuePublicAccessToken(account, claims.sid, claims.scope);
    return {
      access_token: publicToken,
      refresh_token: refresh,
      token_type: 'Bearer',
      expires_in: 900,
      scope: claims.scope ?? DEFAULT_SCOPE,
    };
  }

  private scope(value = DEFAULT_SCOPE): string {
    const scopes = [...new Set(value.trim().split(/\s+/))];
    if (!scopes.length || scopes.some((scope) => !['openid', 'profile', 'email'].includes(scope))) {
      throw new ApiException(
        'INVALID_SCOPE',
        'Ứng dụng local chỉ được cấp openid profile email.',
        400,
      );
    }
    return scopes.join(' ');
  }

  private clientId(): string {
    return this.config.get<string>('auth.clientId') ?? 'aio-local';
  }

  private assertClient(input: ClientRequest, authorization?: string, confidential = false): void {
    let id = input.client_id;
    let secret = input.client_secret;
    if (authorization?.startsWith('Basic ')) {
      try {
        const decoded = Buffer.from(authorization.slice(6), 'base64').toString('utf8');
        const separator = decoded.indexOf(':');
        if (separator < 0) throw new Error('Invalid Basic');
        const basicId = decodeURIComponent(decoded.slice(0, separator).replace(/\+/g, ' '));
        const basicSecret = decodeURIComponent(decoded.slice(separator + 1).replace(/\+/g, ' '));
        if (id !== basicId || (secret !== undefined && secret !== basicSecret))
          throw new Error('Conflicting credentials');
        id = basicId;
        secret = basicSecret;
      } catch {
        throw new ApiException('INVALID_CLIENT', 'Thông tin ứng dụng không hợp lệ.', 401);
      }
    }
    const expected = this.config.get<string>('auth.clientSecret');
    if (
      id !== this.clientId() ||
      ((expected || confidential) && !same(secret ?? '', expected ?? ''))
    ) {
      throw new ApiException('INVALID_CLIENT', 'Thông tin ứng dụng không hợp lệ.', 401);
    }
  }
}

function same(left: string, right: string): boolean {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}
