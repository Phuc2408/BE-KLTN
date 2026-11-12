import { Global, Module, type OnApplicationShutdown } from '@nestjs/common';
import { DataSource } from 'typeorm';
import projectDataSource from './database/data-source';
import { ConferencesModule } from './modules/conferences/conferences.module';
import { FilesModule } from './modules/files/files.module';
import { HealthModule } from './modules/health/health.module';
import { InternalModule } from './modules/internal/internal.module';
import { ProjectsModule } from './modules/projects/projects.module';
import { SharingModule } from './modules/sharing/sharing.module';

/** One TypeORM `DataSource` for the whole service; queries are plain SQL. */
@Global()
@Module({
  providers: [
    { provide: DataSource, useFactory: (): Promise<DataSource> => projectDataSource.initialize() },
  ],
  exports: [DataSource],
})
class DatabaseModule implements OnApplicationShutdown {
  constructor(private readonly dataSource: DataSource) {}

  async onApplicationShutdown(): Promise<void> {
    await this.dataSource.destroy();
  }
}

@Module({
  imports: [
    DatabaseModule,
    ProjectsModule,
    FilesModule,
    SharingModule,
    ConferencesModule,
    InternalModule,
    HealthModule,
  ],
})
export class AppModule {}
