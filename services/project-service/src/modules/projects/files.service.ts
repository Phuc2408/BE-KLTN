import { HttpStatus, Injectable } from '@nestjs/common';
import { ApiException } from '../../shared/http';
import type { CreateNodeRequestDto, UpdateFileRequestDto } from './files.dto';
import { FilesRepository, type FileRow, type TreeNode } from './files.repository';
import { ANY_ROLE, EDITORS, ProjectsService, UUID_PATTERN } from './projects.service';

type Empty = Record<string, never>;

@Injectable()
export class FilesService {
  constructor(
    private readonly projects: ProjectsService,
    private readonly repository: FilesRepository,
  ) {}

  async tree(projectId: string, userId: string): Promise<{ nodes: TreeNode[] }> {
    await this.projects.requireRole(projectId, userId, ANY_ROLE);
    return { nodes: await this.repository.listNodes(projectId) };
  }

  async createNode(
    projectId: string,
    userId: string,
    input: CreateNodeRequestDto,
  ): Promise<{ nodeId: string }> {
    const project = await this.projects.requireEditable(projectId, userId, EDITORS);
    let parentId = project.rootNodeId;
    if (input.parentId) {
      const parent = await this.requireNode(projectId, input.parentId);
      if (parent.type !== 'folder' && parent.type !== 'project') throw nodeNotFound();
      parentId = parent.id;
    }

    const nodeId = await this.repository.createNode(projectId, parentId, input.name, input.type);
    if (!nodeId) throw nameConflict();
    return { nodeId };
  }

  async renameNode(
    projectId: string,
    userId: string,
    nodeId: string,
    newName: string,
  ): Promise<Empty> {
    await this.projects.requireEditable(projectId, userId, EDITORS);
    const node = await this.requireNode(projectId, nodeId);
    if (node.type === 'project') throw rootConflict();
    if (!(await this.repository.renameNode(projectId, node.id, newName))) throw nameConflict();
    return {};
  }

  async deleteNode(projectId: string, userId: string, nodeId: string): Promise<Empty> {
    await this.projects.requireEditable(projectId, userId, EDITORS);
    const node = await this.requireNode(projectId, nodeId);
    if (node.type === 'project') throw rootConflict();
    await this.repository.deleteNode(projectId, node.id);
    return {};
  }

  async getFile(projectId: string, userId: string, nodeId: string): Promise<unknown> {
    await this.projects.requireRole(projectId, userId, ANY_ROLE);
    const file = await this.requireNode(projectId, nodeId);
    if (file.type !== 'file') throw nodeNotFound();
    return {
      nodeId: file.id,
      fileName: file.name,
      content: file.content ?? '',
      // Filled in once compile-service reports results.
      pdfUrl: '',
      lastError: '',
      revision: file.revision,
    };
  }

  async updateFile(
    projectId: string,
    userId: string,
    nodeId: string,
    input: UpdateFileRequestDto,
  ): Promise<Empty> {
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

  /** Called after the project role check passed, so a miss is a plain 404. */
  private async requireNode(projectId: string, nodeId: string): Promise<FileRow> {
    const node = UUID_PATTERN.test(nodeId)
      ? await this.repository.findNode(projectId, nodeId)
      : null;
    if (!node) throw nodeNotFound();
    return node;
  }
}

function nodeNotFound(): ApiException {
  return new ApiException('NODE_NOT_FOUND', 'Node not found in this project', HttpStatus.NOT_FOUND);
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
