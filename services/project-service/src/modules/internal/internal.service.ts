import { HttpStatus, Injectable } from '@nestjs/common';
import { ApiException } from '../../shared/http';
import { AssetStorage } from '../projects/asset-storage';
import { FilesRepository } from '../files/files.repository';
import type { CompileResultRequestDto } from './internal.dto';
import {
  ProjectsRepository,
  type ProjectRole,
  type ProjectStatus,
} from '../projects/projects.repository';
import { UUID_PATTERN } from '../projects/projects.service';

/** Long enough for a queued compile to start downloading, short enough to be useless later. */
const ASSET_URL_TTL_SECONDS = 300;

/** Answers other backend services; see contracts/internal/project-service.yaml. */
@Injectable()
export class InternalService {
  constructor(
    private readonly projects: ProjectsRepository,
    private readonly files: FilesRepository,
    private readonly storage: AssetStorage,
  ) {}

  async access(
    projectId: string,
    userId: string,
  ): Promise<{ role: ProjectRole; status: ProjectStatus }> {
    const project =
      UUID_PATTERN.test(projectId) && UUID_PATTERN.test(userId)
        ? await this.projects.findForMember(projectId, userId)
        : null;
    if (!project) throw projectNotFound();
    return { role: project.role, status: project.status };
  }

  async compileSource(projectId: string): Promise<unknown> {
    const project = UUID_PATTERN.test(projectId)
      ? await this.projects.findMainNodeId(projectId)
      : null;
    if (!project) throw projectNotFound();

    const nodes = await this.files.listCompileSource(projectId);
    const main = nodes.find((node) => node.id === project.mainNodeId);
    if (!main) {
      throw new ApiException(
        'INVALID_MAIN_ENTRY',
        'The project has no main .tex file to compile',
        HttpStatus.UNPROCESSABLE_ENTITY,
      );
    }

    return {
      projectId,
      mainPath: main.path,
      files: nodes
        .filter((node) => node.type === 'file')
        .map((node) => ({ path: node.path, content: node.content ?? '' })),
      assets: await Promise.all(
        nodes
          .filter((node) => node.type === 'asset')
          .map(async (node) => ({
            path: node.path,
            downloadUrl: await this.storage.downloadUrl(node.id, ASSET_URL_TTL_SECONDS),
          })),
      ),
    };
  }

  async recordCompileResult(projectId: string, result: CompileResultRequestDto): Promise<void> {
    const found =
      UUID_PATTERN.test(projectId) && (await this.projects.recordCompileResult(projectId, result));
    if (!found) throw projectNotFound();
  }
}

function projectNotFound(): ApiException {
  return new ApiException('PROJECT_NOT_FOUND', 'Project not found', HttpStatus.NOT_FOUND);
}
