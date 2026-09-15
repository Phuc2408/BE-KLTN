import { Module } from '@nestjs/common';
import { AssetStorage } from './asset-storage';
import { FilesController } from './files.controller';
import { FilesRepository } from './files.repository';
import { FilesService } from './files.service';
import { ProjectsController } from './projects.controller';
import { ProjectsRepository } from './projects.repository';
import { ProjectsService } from './projects.service';
import { InvitationsController, ProjectSharingController } from './sharing.controller';
import { SharingRepository } from './sharing.repository';
import { SharingService } from './sharing.service';

@Module({
  controllers: [
    ProjectsController,
    FilesController,
    ProjectSharingController,
    InvitationsController,
  ],
  providers: [
    AssetStorage,
    ProjectsService,
    ProjectsRepository,
    FilesService,
    FilesRepository,
    SharingService,
    SharingRepository,
  ],
})
export class ProjectsModule {}
