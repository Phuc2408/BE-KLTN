import type { AccountOrmEntity } from '../../database/entities/account.orm-entity';
import type { IdentityRole, IdentityUser } from './dto/ftisu-contract.dto';
import { ApiException } from '../../shared/http/api-exception';

const ROLES: IdentityRole[] = ['Admin', 'Staff', 'Lecturer', 'Student'];

/** Exact scope-limited FTISU User shape; no UUID assumption or token pass-through. */
export function parseIdentityUser(record: Record<string, unknown>): IdentityUser {
  if (
    (record.id !== undefined && typeof record.id !== 'string') ||
    (record.email !== undefined && record.email !== null && typeof record.email !== 'string') ||
    (record.full_name !== undefined &&
      record.full_name !== null &&
      typeof record.full_name !== 'string') ||
    (record.roles !== undefined &&
      (!Array.isArray(record.roles) ||
        record.roles.some((role) => !ROLES.includes(role as IdentityRole)))) ||
    (record.permissions !== undefined &&
      (!Array.isArray(record.permissions) ||
        record.permissions.some((permission) => typeof permission !== 'string')))
  ) {
    throw new ApiException('FTISU_INVALID_IDENTITY', 'FTISU returned a User that does not match the schema.', 401);
  }
  return Object.fromEntries(
    ['id', 'email', 'full_name', 'roles', 'permissions']
      .filter((key) => key in record)
      .map((key) => [key, record[key]]),
  );
}

/** Provider roles remain authoritative; project memberships are not auth roles. */
export function identityRolesOf(account: AccountOrmEntity): IdentityRole[] {
  if (account.authProvider === 'ftisu') {
    return [...new Set(account.ftisuRoles ?? [])].filter((role): role is IdentityRole =>
      ROLES.includes(role as IdentityRole),
    );
  }
  const stored = (account.identityRoles ?? ['Student']).filter((role) => role !== 'Admin');
  return [...new Set<IdentityRole>(account.role === 'admin' ? ['Admin', ...stored] : stored)];
}

/** FTISU's User schema. AIO's UUID/profile extensions live in /users/profile. */
export function toIdentityUser(account: AccountOrmEntity): IdentityUser {
  return {
    id: account.authProvider === 'ftisu' ? account.ftisuSubject! : account.id,
    email: account.email,
    full_name: account.identityFullName ?? `${account.firstName} ${account.lastName}`.trim(),
    roles: identityRolesOf(account),
  };
}
