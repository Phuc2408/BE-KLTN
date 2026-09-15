import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { AccessTokenGuard, CurrentUserId } from './access-token.guard';
import {
  CreateProjectRequestDto,
  ListProjectsQueryDto,
  RenameProjectRequestDto,
  SetMainEntryRequestDto,
  SetProjectStatusRequestDto,
} from './projects.dto';
import { ProjectsService } from './projects.service';

@Controller('projects')
@UseGuards(AccessTokenGuard)
export class ProjectsController {
  constructor(private readonly projectsService: ProjectsService) {}

  @Get()
  list(@CurrentUserId() userId: string, @Query() query: ListProjectsQueryDto): Promise<unknown> {
    return this.projectsService.list(userId, query);
  }

  @Post()
  create(
    @CurrentUserId() userId: string,
    @Body() input: CreateProjectRequestDto,
  ): Promise<unknown> {
    return this.projectsService.create(userId, input.name);
  }

  @Get(':projectId')
  get(@CurrentUserId() userId: string, @Param('projectId') projectId: string): Promise<unknown> {
    return this.projectsService.get(projectId, userId);
  }

  @Delete(':projectId')
  delete(@CurrentUserId() userId: string, @Param('projectId') projectId: string): Promise<unknown> {
    return this.projectsService.delete(projectId, userId);
  }

  @Patch(':projectId/title')
  rename(
    @CurrentUserId() userId: string,
    @Param('projectId') projectId: string,
    @Body() input: RenameProjectRequestDto,
  ): Promise<unknown> {
    return this.projectsService.rename(projectId, userId, input.title);
  }

  @Post(':projectId/clone')
  clone(@CurrentUserId() userId: string, @Param('projectId') projectId: string): Promise<unknown> {
    return this.projectsService.clone(projectId, userId);
  }

  @Patch(':projectId/main-entry')
  setMainEntry(
    @CurrentUserId() userId: string,
    @Param('projectId') projectId: string,
    @Body() input: SetMainEntryRequestDto,
  ): Promise<unknown> {
    return this.projectsService.setMainEntry(projectId, userId, input.nodeId);
  }

  @Patch(':projectId/status')
  setStatus(
    @CurrentUserId() userId: string,
    @Param('projectId') projectId: string,
    @Body() input: SetProjectStatusRequestDto,
  ): Promise<unknown> {
    return this.projectsService.setStatus(projectId, userId, input.status);
  }
}
