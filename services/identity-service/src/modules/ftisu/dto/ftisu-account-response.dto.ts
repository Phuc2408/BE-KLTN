/** The FTISU profile fields `GET /auth/ftisu/me` passes through. */
export const FTISU_ACCOUNT_FIELDS = ['id', 'email', 'full_name', 'roles', 'permissions'] as const;

/**
 * Answer of `GET /auth/ftisu/me`: a scope-limited FTISU profile. Values come
 * from FTISU unchanged, and a field FTISU does not return is left out.
 */
export class FtisuAccountResponseDto {
  success!: true;
  data!: IdentityUser;
}
import type { IdentityUser } from '../../auth/dto/ftisu-contract.dto';
