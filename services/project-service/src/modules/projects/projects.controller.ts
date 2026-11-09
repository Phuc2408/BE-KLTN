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
import { AccessTokenGuard } from '../../shared/auth/access-token.guard';
import { CurrentUser, type AuthenticatedUser } from '../../shared/auth/current-user.decorator';
import { CreateProjectRequestDto } from './dto/create-project-request.dto';
import { ListProjectsQueryDto } from './dto/list-projects-query.dto';
import { RenameProjectRequestDto } from './dto/rename-project-request.dto';
import { SetMainEntryRequestDto } from './dto/set-main-entry-request.dto';
import { SetProjectStatusRequestDto } from './dto/set-project-status-request.dto';
import { ProjectsService } from './projects.service';

@Controller('projects')
@UseGuards(AccessTokenGuard)
export class ProjectsController {
  constructor(private readonly projectsService: ProjectsService) {}

  @Get()
  list(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: ListProjectsQueryDto,
  ): Promise<unknown> {
    return this.projectsService.list(user.id, query);
  }

  @Post()
  create(
    @CurrentUser() user: AuthenticatedUser,
    @Body() input: CreateProjectRequestDto,
  ): Promise<unknown> {
    return this.projectsService.create(user, input.name);
  }

  @Get(':projectId')
  get(
    @CurrentUser() user: AuthenticatedUser,
    @Param('projectId') projectId: string,
  ): Promise<unknown> {
    return this.projectsService.get(projectId, user.id);
  }

  @Delete(':projectId')
  delete(
    @CurrentUser() user: AuthenticatedUser,
    @Param('projectId') projectId: string,
  ): Promise<unknown> {
    return this.projectsService.delete(projectId, user.id);
  }

  @Patch(':projectId/title')
  rename(
    @CurrentUser() user: AuthenticatedUser,
    @Param('projectId') projectId: string,
    @Body() input: RenameProjectRequestDto,
  ): Promise<unknown> {
    return this.projectsService.rename(projectId, user.id, input.title);
  }

  @Post(':projectId/clone')
  clone(
    @CurrentUser() user: AuthenticatedUser,
    @Param('projectId') projectId: string,
  ): Promise<unknown> {
    return this.projectsService.clone(projectId, user);
  }

  @Patch(':projectId/main-entry')
  setMainEntry(
    @CurrentUser() user: AuthenticatedUser,
    @Param('projectId') projectId: string,
    @Body() input: SetMainEntryRequestDto,
  ): Promise<unknown> {
    return this.projectsService.setMainEntry(projectId, user.id, input.nodeId);
  }

  @Patch(':projectId/status')
  setStatus(
    @CurrentUser() user: AuthenticatedUser,
    @Param('projectId') projectId: string,
    @Body() input: SetProjectStatusRequestDto,
  ): Promise<unknown> {
    return this.projectsService.setStatus(projectId, user.id, input.status);
  }
}
