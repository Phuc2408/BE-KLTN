/** `MessageResponse` in contracts/openapi.yaml. */
export class MessageResponseDto {
  success!: boolean;
  message!: string;
  /** Development only; never returned in production. */
  resetUrl?: string;
}
