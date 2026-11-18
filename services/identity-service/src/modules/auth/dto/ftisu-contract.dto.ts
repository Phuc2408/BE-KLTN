import {
  IsEmail,
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
  ValidateIf,
} from 'class-validator';

/** Public wire contract from FTISU's /api/v1/openapi.json, not AIO profile DTOs. */
export type IdentityRole = 'Admin' | 'Staff' | 'Lecturer' | 'Student';
export interface IdentityUser {
  id?: string;
  email?: string | null;
  full_name?: string | null;
  roles?: IdentityRole[];
  permissions?: string[];
}
export interface TokenSet {
  access_token: string;
  token_type: 'Bearer';
  expires_in: number;
  refresh_token: string;
  scope: string;
  id_token?: string;
}
export interface AuthEnvelope<T> {
  success: true;
  data: T;
}
export interface AuthConfiguration {
  provider: string;
  local_client_id: string;
  uit_email_enabled: boolean;
}
export type TokenVerificationStatus = 'valid' | 'expired' | 'revoked' | 'invalid';
export interface ContractVerificationResult {
  active: boolean;
  status: TokenVerificationStatus;
  token_type?: string;
  client_id?: string;
  sub?: string;
  scope?: string;
  exp?: number;
  iat?: number;
}
export const authResult = <T>(data: T): AuthEnvelope<T> => ({ success: true, data });

export class ClientRequest {
  @IsString() @MinLength(1) @MaxLength(4096) client_id!: string;
  @IsOptional() @IsString() @MaxLength(4096) client_secret?: string;
}
export class ContractLoginRequest extends ClientRequest {
  @IsEmail() @MaxLength(254) email!: string;
  @IsString() @MinLength(1) @MaxLength(4096) password!: string;
  @IsOptional() @IsString() @MaxLength(4096) scope?: string;
}
export class ContractRefreshRequest extends ClientRequest {
  @IsString() @MinLength(1) @MaxLength(4096) refresh_token!: string;
}
export class ContractLogoutRequest {
  @IsOptional() @IsString() @MaxLength(4096) refresh_token?: string;
  @IsOptional() @IsString() @MaxLength(4096) client_id?: string;
  @IsOptional() @IsString() @MaxLength(4096) client_secret?: string;
}
export class ContractRegisterRequest extends ClientRequest {
  @IsString() @MinLength(1) @MaxLength(120) student_code!: string;
  @IsIn(['UIT', 'PERSONAL']) email_kind!: 'UIT' | 'PERSONAL';
  @ValidateIf(
    (input: ContractRegisterRequest) =>
      input.email_kind === 'PERSONAL' || input.personal_email !== undefined,
  )
  @IsEmail()
  @MaxLength(254)
  personal_email?: string;
  @IsString() @MinLength(2) @MaxLength(120) full_name!: string;
  @IsString() @MinLength(8) @MaxLength(128) password!: string;
  @IsString() @MinLength(8) @MaxLength(128) confirm_password!: string;
}
export class ContractForgotPasswordRequest {
  @IsEmail() @MaxLength(254) email!: string;
}
export class ContractResetPasswordRequest {
  @IsString() @MinLength(1) @MaxLength(4096) token!: string;
  @IsString() @MinLength(8) @MaxLength(128) new_password!: string;
  @IsString() @MinLength(8) @MaxLength(128) confirm_password!: string;
}
export class ContractChangePasswordRequest {
  @IsString() @MinLength(1) @MaxLength(4096) current_password!: string;
  @IsString() @MinLength(8) @MaxLength(128) new_password!: string;
  @IsString() @MinLength(8) @MaxLength(128) confirm_password!: string;
}
export class ContractVerifyRequest {
  @IsString() @MinLength(1) @MaxLength(16384) token!: string;
  @IsOptional() @IsString() @MaxLength(4096) client_id?: string;
  @IsOptional() @IsString() @MaxLength(4096) client_secret?: string;
}
