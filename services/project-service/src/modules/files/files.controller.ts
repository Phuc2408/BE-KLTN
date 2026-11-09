import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  StreamableFile,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { AccessTokenGuard } from '../../shared/auth/access-token.guard';
import { CurrentUser, type AuthenticatedUser } from '../../shared/auth/current-user.decorator';
import { CreateNodeRequestDto } from './dto/create-node-request.dto';
import { RenameNodeRequestDto } from './dto/rename-node-request.dto';
import { UpdateFileRequestDto } from './dto/update-file-request.dto';
import { FilesService } from './files.service';

/** Figures and scanned pages; larger files belong outside a LaTeX project. */
const MAX_ASSET_BYTES = 10 * 1024 * 1024;

@Controller('projects/:projectId')
@UseGuards(AccessTokenGuard)
export class FilesController {
  constructor(private readonly filesService: FilesService) {}

  @Get('tree')
  tree(
    @CurrentUser() user: AuthenticatedUser,
    @Param('projectId') projectId: string,
  ): Promise<unknown> {
    return this.filesService.tree(projectId, user.id);
  }

  @Post('nodes')
  createNode(
    @CurrentUser() user: AuthenticatedUser,
    @Param('projectId') projectId: string,
    @Body() input: CreateNodeRequestDto,
  ): Promise<unknown> {
    return this.filesService.createNode(projectId, user.id, input);
  }

  @Patch('nodes/:nodeId')
  renameNode(
    @CurrentUser() user: AuthenticatedUser,
    @Param('projectId') projectId: string,
    @Param('nodeId') nodeId: string,
    @Body() input: RenameNodeRequestDto,
  ): Promise<unknown> {
    return this.filesService.renameNode(projectId, user.id, nodeId, input.newName);
  }

  @Delete('nodes/:nodeId')
  deleteNode(
    @CurrentUser() user: AuthenticatedUser,
    @Param('projectId') projectId: string,
    @Param('nodeId') nodeId: string,
  ): Promise<unknown> {
    return this.filesService.deleteNode(projectId, user.id, nodeId);
  }

  @Post('assets')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_ASSET_BYTES, files: 1 } }))
  uploadAsset(
    @CurrentUser() user: AuthenticatedUser,
    @Param('projectId') projectId: string,
    @UploadedFile() file: Express.Multer.File | undefined,
    @Body('parentId') parentId: string | undefined,
  ): Promise<unknown> {
    return this.filesService.uploadAsset(projectId, user.id, file, parentId);
  }

  @Get('assets/:nodeId')
  async getAsset(
    @CurrentUser() user: AuthenticatedUser,
    @Param('projectId') projectId: string,
    @Param('nodeId') nodeId: string,
  ): Promise<StreamableFile> {
    const asset = await this.filesService.getAsset(projectId, user.id, nodeId);
    return new StreamableFile(asset.body, {
      type: asset.contentType,
      // Never rendered inline from the API origin, so an uploaded HTML or SVG cannot run.
      disposition: `attachment; filename*=UTF-8''${encodeURIComponent(asset.name)}`,
    });
  }

  @Get('files/:nodeId')
  getFile(
    @CurrentUser() user: AuthenticatedUser,
    @Param('projectId') projectId: string,
    @Param('nodeId') nodeId: string,
  ): Promise<unknown> {
    return this.filesService.getFile(projectId, user.id, nodeId);
  }

  @Patch('files/:nodeId')
  updateFile(
    @CurrentUser() user: AuthenticatedUser,
    @Param('projectId') projectId: string,
    @Param('nodeId') nodeId: string,
    @Body() input: UpdateFileRequestDto,
  ): Promise<unknown> {
    return this.filesService.updateFile(projectId, user.id, nodeId, input);
  }
}
