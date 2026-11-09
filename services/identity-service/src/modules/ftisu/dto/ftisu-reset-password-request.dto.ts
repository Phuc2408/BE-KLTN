import { IsString, MaxLength, MinLength } from 'class-validator';

/** `FtisuResetPassword` in contracts/openapi.yaml. */
export class FtisuResetPasswordRequestDto {
  @IsString()
  @MinLength(1)
  @MaxLength(4096)
  token!: string;

  @IsString()
  @MinLength(8)
  @MaxLength(4096)
  new_password!: string;

  @IsString()
  @MinLength(8)
  @MaxLength(4096)
  confirm_password!: string;
}
