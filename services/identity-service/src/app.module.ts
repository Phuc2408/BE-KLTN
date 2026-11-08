import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AccountOrmEntity } from './database/entities/account.orm-entity';
import { AuditEventOrmEntity } from './database/entities/audit-event.orm-entity';
import { PasswordResetTokenOrmEntity } from './database/entities/password-reset-token.orm-entity';
import { RefreshSessionOrmEntity } from './database/entities/refresh-session.orm-entity';
import { AdminModule } from './modules/admin/admin.module';
import { AuthModule } from './modules/auth/auth.module';
import { HealthModule } from './modules/health/health.module';
import { UsersModule } from './modules/users/users.module';
import { FtisuModule } from './modules/ftisu/ftisu.module';
import { configuration, validateEnvironment } from './shared/config/environment';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      cache: true,
      load: [configuration],
      validate: validateEnvironment,
    }),
    TypeOrmModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        type: 'postgres' as const,
        host: config.getOrThrow<string>('database.host'),
        port: config.getOrThrow<number>('database.port'),
        database: config.getOrThrow<string>('database.name'),
        username: config.getOrThrow<string>('database.user'),
        password: config.getOrThrow<string>('database.password'),
        ssl: config.get<boolean>('database.ssl') ? { rejectUnauthorized: false } : false,
        entities: [
          AccountOrmEntity,
          RefreshSessionOrmEntity,
          PasswordResetTokenOrmEntity,
          AuditEventOrmEntity,
        ],
        synchronize: false,
        migrationsRun: false,
        retryAttempts: 10,
        retryDelay: 1_000,
      }),
    }),
    AuthModule,
    FtisuModule,
    UsersModule,
    AdminModule,
    HealthModule,
  ],
})
export class AppModule {}
