import { IsOptional, IsString } from 'class-validator';

/** Body of internal `POST /internal/auth/ftisu/resolve`, sent by api-gateway. */
export class ResolveFtisuSessionRequestDto {
  /** The opaque `ftisu_session` cookie value. A missing token answers 401. */
  @IsOptional()
  @IsString()
  sessionToken?: string;
}
