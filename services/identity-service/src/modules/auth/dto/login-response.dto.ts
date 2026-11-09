/** `LoginResponse` in contracts/openapi.yaml. */
export class LoginResponseDto {
  success!: true;
  message!: string;
  accessToken!: string;
  refreshToken!: string;
  userId!: string;
}
