import { IsEmail, IsString, MaxLength, MinLength } from 'class-validator';
import { NormalizeEmail, Trim } from '../../../shared/validation';

export class RegisterRequestDto {
  @Trim()
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  fullName!: string;

  @NormalizeEmail()
  @IsEmail()
  @MaxLength(254)
  email!: string;

  @IsString()
  @MinLength(8)
  @MaxLength(128)
  password!: string;
}
