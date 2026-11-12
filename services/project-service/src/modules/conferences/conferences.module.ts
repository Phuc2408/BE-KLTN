import { Module } from '@nestjs/common';
import { ProjectsModule } from '../projects/projects.module';
import { ConferenceAccess } from './conference-access';
import { ConferencesController } from './conferences.controller';
import { ConferencesRepository } from './conferences.repository';
import { ConferencesService } from './conferences.service';
import { NotificationsController } from './notifications.controller';
import { NotificationsService } from './notifications.service';
import { PapersController } from './papers.controller';
import { PapersRepository } from './papers.repository';
import { PapersService } from './papers.service';

/**
 * The conference review workflow: conferences and their groups, the papers
 * groups submit as PDF versions, the advisor's comments and review, and the
 * in-app notifications that tell everyone what happened.
 */
@Module({
  imports: [ProjectsModule],
  controllers: [ConferencesController, PapersController, NotificationsController],
  providers: [
    ConferenceAccess,
    ConferencesRepository,
    ConferencesService,
    NotificationsService,
    PapersRepository,
    PapersService,
  ],
})
export class ConferencesModule {}
