import 'reflect-metadata';
import { config as loadEnvironment } from 'dotenv';
import { join } from 'node:path';
import { DataSource } from 'typeorm';
import { AccountOrmEntity } from './entities/account.orm-entity';
import { AuditEventOrmEntity } from './entities/audit-event.orm-entity';
import { PasswordResetTokenOrmEntity } from './entities/password-reset-token.orm-entity';
import { RefreshSessionOrmEntity } from './entities/refresh-session.orm-entity';

loadEnvironment({ path: process.env.ENV_FILE ?? '.env', quiet: true });

const identityDataSource = new DataSource({
  type: 'postgres',
  host: process.env.DATABASE_HOST,
  port: Number(process.env.DATABASE_PORT ?? 5432),
  database: process.env.DATABASE_NAME,
  username: process.env.DATABASE_USER,
  password: process.env.DATABASE_PASSWORD,
  ssl: process.env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : false,
  entities: [
    AccountOrmEntity,
    RefreshSessionOrmEntity,
    PasswordResetTokenOrmEntity,
    AuditEventOrmEntity,
  ],
  migrations: [join(process.cwd(), 'migrations/*.cjs')],
  migrationsTableName: 'identity_migrations',
  synchronize: false,
});

export default identityDataSource;
