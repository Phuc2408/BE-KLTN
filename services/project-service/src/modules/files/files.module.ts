import { Module } from '@nestjs/common';
import { ProjectsModule } from '../projects/projects.module';
import { FilesController } from './files.controller';
import { FilesRepository } from './files.repository';
import { FilesService } from './files.service';

/** The project tree: folders, text files and uploaded assets. */
@Module({
  imports: [ProjectsModule],
  controllers: [FilesController],
  providers: [FilesService, FilesRepository],
  exports: [FilesRepository],
})
export class FilesModule {}
