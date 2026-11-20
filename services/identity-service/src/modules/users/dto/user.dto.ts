import type { AccountRole } from '../../../database/entities/account.orm-entity';
import type { IdentityRole } from '../../auth/dto/ftisu-contract.dto';

/**
 * `User` in contracts/openapi.yaml. The snake-case names are the shape the
 * frontend consumes. The FTISU fields appear only on FTISU-managed accounts.
 */
export class UserDto {
  id!: string;
  first_name!: string;
  last_name!: string;
  email!: string;
  role!: AccountRole;
  full_name!: string;
  roles!: IdentityRole[];
  authProvider?: 'local' | 'ftisu';
  academicRole?: 'student' | 'advisor';
  ftisuRoles?: string[];
}
