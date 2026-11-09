import { Module } from '@nestjs/common';
import { FilesModule } from '../files/files.module';
import { ProjectsModule } from '../projects/projects.module';
import { InternalController } from './internal.controller';
import { InternalService } from './internal.service';

/** Service-to-service API for compile-service and ai-service; never proxied by the gateway. */
@Module({
  imports: [ProjectsModule, FilesModule],
  controllers: [InternalController],
  providers: [InternalService],
})
export class InternalModule {}
