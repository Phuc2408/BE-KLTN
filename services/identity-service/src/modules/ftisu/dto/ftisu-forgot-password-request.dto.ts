import { IsEmail, MaxLength } from 'class-validator';

/** Body of `POST /auth/ftisu/forgot-password`. */
export class FtisuForgotPasswordRequestDto {
  @IsEmail()
  @MaxLength(254)
  email!: string;
}
