import { IsString, MaxLength, MinLength } from 'class-validator';

/** Body of `POST /auth/ftisu/change-password`. */
export class FtisuChangePasswordRequestDto {
  @IsString()
  @MinLength(1)
  @MaxLength(4096)
  current_password!: string;

  @IsString()
  @MinLength(8)
  @MaxLength(4096)
  new_password!: string;

  @IsString()
  @MinLength(8)
  @MaxLength(4096)
  confirm_password!: string;
}
