import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import identityDataSource from '../data-source';
import { AccountOrmEntity } from '../entities/account.orm-entity';
import type { IdentityRole } from '../../modules/auth/dto/ftisu-contract.dto';

/** Operator-only role setup. FTISU identities must be changed at the provider. */
async function main(): Promise<void> {
  const email = process.argv[2]?.trim().toLowerCase();
  const roles = [...new Set(process.argv[3]?.split(',') ?? [])];
  if (
    !email ||
    !roles.length ||
    roles.some((role) => !['Admin', 'Staff', 'Lecturer', 'Student'].includes(role))
  ) {
    throw new Error('Usage: npm run auth:set-roles -- <email> <Admin,Staff,Lecturer,Student>');
  }
  await identityDataSource.initialize();
  try {
    await identityDataSource.transaction(async (manager) => {
      const accounts = manager.getRepository(AccountOrmEntity);
      const account = await accounts.findOne({
        where: { email },
        lock: { mode: 'pessimistic_write' },
      });
      if (!account || account.authProvider !== 'local')
        throw new Error('An existing local account is required; FTISU roles are provider-managed.');
      await accounts.update(account.id, {
        role: roles.includes('Admin') ? 'admin' : 'user',
        identityRoles: roles as IdentityRole[],
      });
      await manager.query(
        `INSERT INTO audit_events(id,event_type,actor_account_id,target_account_id,detail)
        VALUES($1,'LocalIdentityRolesChanged',NULL,$2,$3::jsonb)`,
        [randomUUID(), account.id, JSON.stringify({ roles })],
      );
    });
    console.log(
      'Updated local identity roles. Existing sessions reload roles on their next protected request.',
    );
  } finally {
    await identityDataSource.destroy();
  }
}
main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : 'Role update failed');
  process.exitCode = 1;
});
