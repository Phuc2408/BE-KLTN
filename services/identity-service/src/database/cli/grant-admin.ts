import 'reflect-metadata';
import identityDataSource from '../data-source';
import { AccountOrmEntity } from '../entities/account.orm-entity';

/**
 * Promotes an existing account to `admin`. No HTTP endpoint grants the admin
 * role, so the first administrator is created here by an operator with database
 * access. Usage: `npm run admin:grant -- operator@example.com`.
 */
async function main(): Promise<void> {
  const email = process.argv[2]?.trim().toLowerCase();
  if (!email) {
    throw new Error('Usage: npm run admin:grant -- <email>');
  }

  await identityDataSource.initialize();
  try {
    const accounts = identityDataSource.getRepository(AccountOrmEntity);
    const account = await accounts.findOneBy({ email });
    if (!account) {
      throw new Error(`No account is registered with ${email}`);
    }
    if (account.authProvider !== 'local') throw new Error('FTISU roles must be changed at FTISU.');

    if (account.role !== 'admin') {
      await accounts.update(account.id, { role: 'admin' });
    }
    console.log(JSON.stringify({ id: account.id, email: account.email, role: 'admin' }));
  } finally {
    await identityDataSource.destroy();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
