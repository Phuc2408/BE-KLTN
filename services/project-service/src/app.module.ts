import { Controller, Get, Global, Module, type OnApplicationShutdown } from '@nestjs/common';
import { DataSource } from 'typeorm';
import projectDataSource from './database/data-source';
import { ProjectsModule } from './modules/projects/projects.module';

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

@Controller('health')
class HealthController {
  constructor(private readonly dataSource: DataSource) {}

  @Get()
  async check(): Promise<{ status: 'ok'; database: 'up' }> {
    await this.dataSource.query('SELECT 1');
    return { status: 'ok', database: 'up' };
  }
}

@Module({
  imports: [DatabaseModule, ProjectsModule],
  controllers: [HealthController],
})
export class AppModule {}
