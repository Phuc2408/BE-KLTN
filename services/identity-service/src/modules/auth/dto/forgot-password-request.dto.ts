import { IsEmail, MaxLength } from 'class-validator';
import { NormalizeEmail } from '../../../shared/validation';

export class ForgotPasswordRequestDto {
  @NormalizeEmail()
  @IsEmail()
  @MaxLength(254)
  email!: string;
}
