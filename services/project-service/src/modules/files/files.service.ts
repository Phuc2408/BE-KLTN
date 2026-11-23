import type { Readable } from 'node:stream';
import { buffer } from 'node:stream/consumers';
import { HttpStatus, Injectable } from '@nestjs/common';
import { strToU8, zipSync, type Zippable } from 'fflate';
import type { EmptyResponseDto } from '../../shared/dto/empty-response.dto';
import { ApiException } from '../../shared/http';
import { isUuid } from '../../shared/validation';
import { AssetStorage } from '../projects/asset-storage';
import { ANY_ROLE, EDITORS, ProjectsService } from '../projects/projects.service';
import { NODE_NAME } from './decorators/is-node-name.decorator';
import type { CreateNodeRequestDto } from './dto/create-node-request.dto';
import type { CreateNodeResponseDto } from './dto/create-node-response.dto';
import type { FileContentResponseDto } from './dto/file-content-response.dto';
import type { ProjectTreeResponseDto } from './dto/project-tree-response.dto';
import type { UpdateFileRequestDto } from './dto/update-file-request.dto';
import type { UploadAssetResponseDto } from './dto/upload-asset-response.dto';
import { FilesRepository, type FileRow } from './files.repository';

@Injectable()
export class FilesService {
  constructor(
    private readonly projects: ProjectsService,
    private readonly repository: FilesRepository,
    private readonly storage: AssetStorage,
  ) {}

  async tree(projectId: string, userId: string): Promise<ProjectTreeResponseDto> {
    await this.projects.requireRole(projectId, userId, ANY_ROLE);
    return { nodes: await this.repository.listNodes(projectId) };
  }

  async createNode(
    projectId: string,
    userId: string,
    input: CreateNodeRequestDto,
  ): Promise<CreateNodeResponseDto> {
    const project = await this.projects.requireEditable(projectId, userId, EDITORS);
    const parentId = await this.resolveParent(projectId, project.rootNodeId, input.parentId);
    const nodeId = await this.repository.createNode(projectId, parentId, input.name, input.type);
    if (!nodeId) throw nameConflict();
    return { nodeId };
  }

  async uploadAsset(
    projectId: string,
    userId: string,
    file: Express.Multer.File | undefined,
    parentIdInput: string | undefined,
  ): Promise<UploadAssetResponseDto> {
    const project = await this.projects.requireEditable(projectId, userId, EDITORS);
    if (!file) throw invalid('A file field is required');
    // Multipart filenames arrive as latin1; browsers send UTF-8 bytes.
    const name = Buffer.from(file.originalname, 'latin1').toString('utf8').trim();
    if (name.length === 0 || name.length > 255 || !NODE_NAME.test(name)) {
      throw invalid('The file name is not a valid node name');
    }

    const parentId = await this.resolveParent(projectId, project.rootNodeId, parentIdInput);
    const contentType = file.mimetype || 'application/octet-stream';
    const nodeId = await this.repository.createNode(
      projectId,
      parentId,
      name,
      'asset',
      contentType,
    );
    if (!nodeId) throw nameConflict();
    try {
      await this.storage.put(nodeId, file.buffer, contentType);
    } catch (error) {
      await this.repository.deleteNode(projectId, nodeId);
      throw error;
    }
    return { nodeId, name, path: await this.repository.nodePath(nodeId) };
  }

  async getAsset(
    projectId: string,
    userId: string,
    nodeId: string,
  ): Promise<{ name: string; contentType: string; body: Readable }> {
    await this.projects.requireRole(projectId, userId, ANY_ROLE);
    const asset = await this.requireNode(projectId, nodeId);
    if (asset.type !== 'asset') throw nodeNotFound();
    const body = await this.storage.get(asset.id);
    if (!body) throw nodeNotFound();
    return {
      name: asset.name,
      contentType: asset.contentType ?? 'application/octet-stream',
      body,
    };
  }

  /**
   * The whole project as a ZIP, laid out as in the editor. Text files are
   * compressed; assets are mostly images and PDFs, already compressed, so they
   * are stored as they are.
   */
  async zip(projectId: string, userId: string): Promise<{ fileName: string; bytes: Uint8Array }> {
    const project = await this.projects.requireRole(projectId, userId, ANY_ROLE);
    const nodes = await this.repository.listArchive(projectId);
    const contents = await Promise.all(
      nodes.map(async (node): Promise<Zippable[string] | null> => {
        if (node.type === 'folder') return {};
        if (node.type === 'file') return [strToU8(node.content ?? ''), { level: 6 }];
        const body = await this.storage.get(node.id);
        // An asset whose bytes are gone is left out rather than failing the download.
        return body ? [await buffer(body), { level: 0 }] : null;
      }),
    );
    // Filled in path order, which the archive keeps.
    const entries: Zippable = {};
    nodes.forEach((node, index) => {
      const content = contents[index];
      if (content) entries[node.path] = content;
    });
    return { fileName: zipFileName(project.title), bytes: zipSync(entries) };
  }

  async renameNode(
    projectId: string,
    userId: string,
    nodeId: string,
    newName: string,
  ): Promise<EmptyResponseDto> {
    await this.projects.requireEditable(projectId, userId, EDITORS);
    const node = await this.requireNode(projectId, nodeId);
    if (node.type === 'project') throw rootConflict();
    if (!(await this.repository.renameNode(projectId, node.id, newName))) throw nameConflict();
    return {};
  }

  async deleteNode(projectId: string, userId: string, nodeId: string): Promise<EmptyResponseDto> {
    await this.projects.requireEditable(projectId, userId, EDITORS);
    const node = await this.requireNode(projectId, nodeId);
    if (node.type === 'project') throw rootConflict();
    const assetIds = await this.repository.assetIdsUnder(projectId, node.id);
    await this.repository.deleteNode(projectId, node.id);
    await this.storage.remove(assetIds);
    return {};
  }

  async getFile(
    projectId: string,
    userId: string,
    nodeId: string,
  ): Promise<FileContentResponseDto> {
    const project = await this.projects.requireRole(projectId, userId, ANY_ROLE);
    const file = await this.requireNode(projectId, nodeId);
    if (file.type !== 'file') throw nodeNotFound();
    return {
      nodeId: file.id,
      fileName: file.name,
      content: file.content ?? '',
      // The latest PDF stays visible after a failed build, next to that build's error.
      pdfUrl: project.lastPdfJobId
        ? `/projects/${project.id}/compilations/${project.lastPdfJobId}/pdf`
        : '',
      lastError: project.lastCompileError ?? '',
      revision: file.revision,
    };
  }

  async updateFile(
    projectId: string,
    userId: string,
    nodeId: string,
    input: UpdateFileRequestDto,
  ): Promise<EmptyResponseDto> {
    await this.projects.requireEditable(projectId, userId, EDITORS);
    const file = await this.requireNode(projectId, nodeId);
    if (file.type !== 'file') throw nodeNotFound();
    const saved = await this.repository.updateFile(
      projectId,
      file.id,
      input.content,
      input.baseRevision,
    );
    if (!saved) {
      throw new ApiException(
        'FILE_REVISION_CONFLICT',
        'The file changed since the revision this edit was based on',
        HttpStatus.CONFLICT,
      );
    }
    return {};
  }

  /** A new node goes under the root unless a folder of the same project is named. */
  private async resolveParent(
    projectId: string,
    rootNodeId: string,
    parentId: string | undefined,
  ): Promise<string> {
    if (!parentId) return rootNodeId;
    const parent = await this.requireNode(projectId, parentId);
    if (parent.type !== 'folder' && parent.type !== 'project') throw nodeNotFound();
    return parent.id;
  }

  /** Called after the project role check passed, so a miss is a plain 404. */
  private async requireNode(projectId: string, nodeId: string): Promise<FileRow> {
    const node = isUuid(nodeId) ? await this.repository.findNode(projectId, nodeId) : null;
    if (!node) throw nodeNotFound();
    return node;
  }
}

/** A project title as a file name: no path separators or characters Windows refuses. */
export function zipFileName(title: string): string {
  const name = title
    .replace(/[\\/:*?"<>|\p{Cc}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/, '');
  return `${name || 'project'}.zip`;
}

function nodeNotFound(): ApiException {
  return new ApiException('NODE_NOT_FOUND', 'Node not found in this project', HttpStatus.NOT_FOUND);
}

function invalid(message: string): ApiException {
  return new ApiException('VALIDATION_FAILED', message, HttpStatus.BAD_REQUEST);
}

function nameConflict(): ApiException {
  return new ApiException(
    'NODE_NAME_CONFLICT',
    'A file or folder with this name already exists here',
    HttpStatus.CONFLICT,
  );
}

function rootConflict(): ApiException {
  return new ApiException(
    'PROJECT_STATE_CONFLICT',
    'The project root is renamed or deleted through the project endpoints',
    HttpStatus.CONFLICT,
  );
}
