import { Module } from '@nestjs/common';
import { AssetStorage } from './asset-storage';
import { ProjectsController } from './projects.controller';
import { ProjectsRepository } from './projects.repository';
import { ProjectsService } from './projects.service';

/**
 * Projects and their membership checks. Exports `ProjectsService` so the other
 * feature modules can call `requireRole`, and the repository and asset storage
 * that the internal compile API reads.
 */
@Module({
  controllers: [ProjectsController],
  providers: [ProjectsService, ProjectsRepository, AssetStorage],
  exports: [ProjectsService, ProjectsRepository, AssetStorage],
})
export class ProjectsModule {}
