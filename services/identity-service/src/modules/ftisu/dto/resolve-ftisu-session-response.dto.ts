/** Answer of internal `POST /internal/auth/ftisu/resolve`. */
export class ResolveFtisuSessionResponseDto {
  /** Short-lived local access token for the FTISU session's account. */
  accessToken!: string;
}
