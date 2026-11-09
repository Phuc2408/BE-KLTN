/** `PasswordResetResponse` in contracts/openapi.yaml. */
export class PasswordResetResponseDto {
  sentTo!: string;
  expiresAt!: string;
  /** Development only; never returned in production. */
  resetUrl?: string;
}
