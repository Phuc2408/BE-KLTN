import 'reflect-metadata';
import { join } from 'node:path';
import { DataSource } from 'typeorm';
import { readEnv } from '../shared/env';

/** Used by the application and by the TypeORM migration CLI. Queries are plain SQL. */
const projectDataSource = new DataSource({
  type: 'postgres',
  host: readEnv('DATABASE_HOST'),
  port: Number(process.env.DATABASE_PORT ?? 5432),
  database: readEnv('DATABASE_NAME'),
  username: readEnv('DATABASE_USER'),
  password: readEnv('DATABASE_PASSWORD'),
  ssl: process.env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : false,
  migrations: [join(process.cwd(), 'migrations/*.cjs')],
  migrationsTableName: 'project_migrations',
  synchronize: false,
});

export default projectDataSource;
