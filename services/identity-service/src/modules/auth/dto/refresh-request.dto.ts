import { IsString, MinLength } from 'class-validator';

/** Body of `POST /auth/refresh` and `POST /auth/logout`. */
export class RefreshRequestDto {
  @IsString()
  @MinLength(20)
  refreshToken!: string;
}
