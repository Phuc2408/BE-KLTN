import { IsEmail, IsIn, IsString, MaxLength, MinLength, ValidateIf } from 'class-validator';

/**
 * Body of `POST /auth/ftisu/register`. Field names are FTISU's and are
 * forwarded as they are; FTISU applies its own registration rules on top.
 */
export class FtisuRegisterRequestDto {
  @IsString()
  @MinLength(1)
  @MaxLength(4096)
  student_code!: string;

  @IsIn(['UIT', 'PERSONAL'])
  email_kind!: 'UIT' | 'PERSONAL';

  /** Required when `email_kind` is `PERSONAL`. */
  @ValidateIf(
    (input: FtisuRegisterRequestDto) =>
      input.email_kind === 'PERSONAL' || input.personal_email !== undefined,
  )
  @IsEmail()
  @MaxLength(254)
  personal_email?: string;

  @IsString()
  @MinLength(1)
  @MaxLength(4096)
  full_name!: string;

  @IsString()
  @MinLength(8)
  @MaxLength(4096)
  password!: string;

  @IsString()
  @MinLength(8)
  @MaxLength(4096)
  confirm_password!: string;
}
