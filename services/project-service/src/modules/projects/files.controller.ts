import { Body, Controller, Delete, Get, Param, Patch, Post, UseGuards } from '@nestjs/common';
import { AccessTokenGuard, CurrentUser } from './access-token.guard';
import { CreateNodeRequestDto, RenameNodeRequestDto, UpdateFileRequestDto } from './files.dto';
import { FilesService } from './files.service';

@Controller('projects/:projectId')
@UseGuards(AccessTokenGuard)
export class FilesController {
  constructor(private readonly filesService: FilesService) {}

  @Get('tree')
  tree(@CurrentUser() user: CurrentUser, @Param('projectId') projectId: string): Promise<unknown> {
    return this.filesService.tree(projectId, user.id);
  }

  @Post('nodes')
  createNode(
    @CurrentUser() user: CurrentUser,
    @Param('projectId') projectId: string,
    @Body() input: CreateNodeRequestDto,
  ): Promise<unknown> {
    return this.filesService.createNode(projectId, user.id, input);
  }

  @Patch('nodes/:nodeId')
  renameNode(
    @CurrentUser() user: CurrentUser,
    @Param('projectId') projectId: string,
    @Param('nodeId') nodeId: string,
    @Body() input: RenameNodeRequestDto,
  ): Promise<unknown> {
    return this.filesService.renameNode(projectId, user.id, nodeId, input.newName);
  }

  @Delete('nodes/:nodeId')
  deleteNode(
    @CurrentUser() user: CurrentUser,
    @Param('projectId') projectId: string,
    @Param('nodeId') nodeId: string,
  ): Promise<unknown> {
    return this.filesService.deleteNode(projectId, user.id, nodeId);
  }

  @Get('files/:nodeId')
  getFile(
    @CurrentUser() user: CurrentUser,
    @Param('projectId') projectId: string,
    @Param('nodeId') nodeId: string,
  ): Promise<unknown> {
    return this.filesService.getFile(projectId, user.id, nodeId);
  }

  @Patch('files/:nodeId')
  updateFile(
    @CurrentUser() user: CurrentUser,
    @Param('projectId') projectId: string,
    @Param('nodeId') nodeId: string,
    @Body() input: UpdateFileRequestDto,
  ): Promise<unknown> {
    return this.filesService.updateFile(projectId, user.id, nodeId, input);
  }
}
