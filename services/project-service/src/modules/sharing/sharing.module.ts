import { Module } from '@nestjs/common';
import { ProjectsModule } from '../projects/projects.module';
import { InvitationsController } from './invitations.controller';
import { SharingController } from './sharing.controller';
import { SharingRepository } from './sharing.repository';
import { SharingService } from './sharing.service';

/** Project members and the invitations that add them. */
@Module({
  imports: [ProjectsModule],
  controllers: [SharingController, InvitationsController],
  providers: [SharingService, SharingRepository],
})
export class SharingModule {}
