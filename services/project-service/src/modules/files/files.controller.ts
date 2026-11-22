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
import type { EmptyResponseDto } from '../../shared/dto/empty-response.dto';
import { CreateNodeRequestDto } from './dto/create-node-request.dto';
import type { CreateNodeResponseDto } from './dto/create-node-response.dto';
import type { FileContentResponseDto } from './dto/file-content-response.dto';
import type { ProjectTreeResponseDto } from './dto/project-tree-response.dto';
import { RenameNodeRequestDto } from './dto/rename-node-request.dto';
import { UpdateFileRequestDto } from './dto/update-file-request.dto';
import { UploadAssetRequestDto } from './dto/upload-asset-request.dto';
import type { UploadAssetResponseDto } from './dto/upload-asset-response.dto';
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
  ): Promise<ProjectTreeResponseDto> {
    return this.filesService.tree(projectId, user.id);
  }

  @Post('nodes')
  createNode(
    @CurrentUser() user: AuthenticatedUser,
    @Param('projectId') projectId: string,
    @Body() input: CreateNodeRequestDto,
  ): Promise<CreateNodeResponseDto> {
    return this.filesService.createNode(projectId, user.id, input);
  }

  @Patch('nodes/:nodeId')
  renameNode(
    @CurrentUser() user: AuthenticatedUser,
    @Param('projectId') projectId: string,
    @Param('nodeId') nodeId: string,
    @Body() input: RenameNodeRequestDto,
  ): Promise<EmptyResponseDto> {
    return this.filesService.renameNode(projectId, user.id, nodeId, input.newName);
  }

  @Delete('nodes/:nodeId')
  deleteNode(
    @CurrentUser() user: AuthenticatedUser,
    @Param('projectId') projectId: string,
    @Param('nodeId') nodeId: string,
  ): Promise<EmptyResponseDto> {
    return this.filesService.deleteNode(projectId, user.id, nodeId);
  }

  @Post('assets')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_ASSET_BYTES, files: 1 } }))
  uploadAsset(
    @CurrentUser() user: AuthenticatedUser,
    @Param('projectId') projectId: string,
    @UploadedFile() file: Express.Multer.File | undefined,
    @Body() input: UploadAssetRequestDto,
  ): Promise<UploadAssetResponseDto> {
    return this.filesService.uploadAsset(projectId, user.id, file, input.parentId);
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

  @Get('zip')
  async zip(
    @CurrentUser() user: AuthenticatedUser,
    @Param('projectId') projectId: string,
  ): Promise<StreamableFile> {
    const archive = await this.filesService.zip(projectId, user.id);
    return new StreamableFile(archive.bytes, {
      type: 'application/zip',
      length: archive.bytes.byteLength,
      disposition: `attachment; filename*=UTF-8''${encodeURIComponent(archive.fileName)}`,
    });
  }

  @Get('files/:nodeId')
  getFile(
    @CurrentUser() user: AuthenticatedUser,
    @Param('projectId') projectId: string,
    @Param('nodeId') nodeId: string,
  ): Promise<FileContentResponseDto> {
    return this.filesService.getFile(projectId, user.id, nodeId);
  }

  @Patch('files/:nodeId')
  updateFile(
    @CurrentUser() user: AuthenticatedUser,
    @Param('projectId') projectId: string,
    @Param('nodeId') nodeId: string,
    @Body() input: UpdateFileRequestDto,
  ): Promise<EmptyResponseDto> {
    return this.filesService.updateFile(projectId, user.id, nodeId, input);
  }
}
