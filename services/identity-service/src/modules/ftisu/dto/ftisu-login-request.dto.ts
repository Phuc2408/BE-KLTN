import { IsEmail, IsString, MaxLength, MinLength } from 'class-validator';

/** Body of `POST /auth/ftisu/login`. */
export class FtisuLoginRequestDto {
  @IsEmail()
  @MaxLength(254)
  email!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(4096)
  password!: string;
}
