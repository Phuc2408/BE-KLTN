import { IsOptional, IsString } from 'class-validator';

/** Query of `GET /auth/ftisu/start`. */
export class FtisuStartQueryDto {
  /** Frontend path to return to after sign-in; unsafe values fall back to `/`. */
  @IsOptional()
  @IsString()
  next?: string;
}
