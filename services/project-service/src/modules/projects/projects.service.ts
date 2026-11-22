import { HttpStatus, Injectable } from '@nestjs/common';
import type { AuthenticatedUser } from '../../shared/auth/current-user.decorator';
import type { EmptyResponseDto } from '../../shared/dto/empty-response.dto';
import { ApiException } from '../../shared/http';
import { isUuid } from '../../shared/validation';
import { AssetStorage } from './asset-storage';
import type { CreateProjectResponseDto } from './dto/create-project-response.dto';
import type { ListProjectsQueryDto } from './dto/list-projects-query.dto';
import type { ProjectDetailDto } from './dto/project-detail.dto';
import type { ProjectListResponseDto } from './dto/project-list-response.dto';
import type { ProjectRole, ProjectRow, ProjectStatus } from './interfaces/project.interface';
import { ProjectsRepository } from './projects.repository';

export const ANY_ROLE: ProjectRole[] = ['owner', 'editor', 'viewer'];
export const EDITORS: ProjectRole[] = ['owner', 'editor'];
export const OWNER: ProjectRole[] = ['owner'];

@Injectable()
export class ProjectsService {
  constructor(
    private readonly repository: ProjectsRepository,
    private readonly storage: AssetStorage,
  ) {}

  async list(userId: string, query: ListProjectsQueryDto): Promise<ProjectListResponseDto> {
    const rows = await this.repository.listForMember(userId, {
      status: query.view === 'archived' || query.view === 'trashed' ? query.view : undefined,
      sharedOnly: query.view === 'shared',
      search: query.search || undefined,
    });
    return {
      projects: rows.map((row) => ({
        id: row.id,
        title: row.title,
        lastModified: row.updatedAt.toISOString(),
        status: row.status,
        access: row.role === 'owner' ? 'owner' : 'shared',
        role: row.role,
        // The dashboard shows "you" for owned projects, so only name other owners.
        ...(row.role !== 'owner' && row.ownerName ? { ownerName: row.ownerName } : {}),
      })),
    };
  }

  async create(user: AuthenticatedUser, name: string): Promise<CreateProjectResponseDto> {
    const projectId = await this.repository.create(user, name, defaultMainFile(name));
    return { projectId };
  }

  async get(projectId: string, userId: string): Promise<ProjectDetailDto> {
    const project = await this.requireRole(projectId, userId, ANY_ROLE);
    return {
      id: project.id,
      title: project.title,
      rootNodeId: project.rootNodeId,
      createdAt: project.createdAt.toISOString(),
      updatedAt: project.updatedAt.toISOString(),
      ...(project.mainNodeId ? { mainNodeId: project.mainNodeId } : {}),
      currentUserRole: project.role,
      ...(project.ownerName ? { ownerName: project.ownerName } : {}),
      // The latest PDF, for members who cannot compile, such as viewers.
      ...(project.lastPdfJobId
        ? { pdfUrl: `/projects/${project.id}/compilations/${project.lastPdfJobId}/pdf` }
        : {}),
    };
  }

  async delete(projectId: string, userId: string): Promise<EmptyResponseDto> {
    await this.requireRole(projectId, userId, OWNER);
    const assetIds = await this.repository.assetIds(projectId);
    await this.repository.delete(projectId);
    await this.storage.remove(assetIds);
    return {};
  }

  async rename(projectId: string, userId: string, title: string): Promise<EmptyResponseDto> {
    await this.requireEditable(projectId, userId, OWNER);
    await this.repository.rename(projectId, title);
    return {};
  }

  async setStatus(
    projectId: string,
    userId: string,
    status: ProjectStatus,
  ): Promise<EmptyResponseDto> {
    await this.requireRole(projectId, userId, OWNER);
    await this.repository.setStatus(projectId, status);
    return {};
  }

  async clone(projectId: string, user: AuthenticatedUser): Promise<CreateProjectResponseDto> {
    const source = await this.requireRole(projectId, user.id, ANY_ROLE);
    const clone = await this.repository.clone(
      source.id,
      user,
      `${source.title} (copy)`.slice(0, 160),
      source.mainNodeId,
    );
    try {
      await this.storage.copy(clone.assetCopies);
    } catch (error) {
      // A clone whose images are missing is worse than no clone.
      await this.repository.delete(clone.projectId);
      await this.storage.remove(clone.assetCopies.map((copy) => copy.to));
      throw error;
    }
    return { projectId: clone.projectId };
  }

  async setMainEntry(projectId: string, userId: string, nodeId: string): Promise<EmptyResponseDto> {
    await this.requireEditable(projectId, userId, EDITORS);
    const node = isUuid(nodeId) ? await this.repository.findNode(projectId, nodeId) : null;
    if (node?.type !== 'file' || !node.name.toLowerCase().endsWith('.tex')) {
      throw new ApiException(
        'INVALID_MAIN_ENTRY',
        'Main entry must be a .tex file in this project',
        HttpStatus.UNPROCESSABLE_ENTITY,
      );
    }
    await this.repository.setMainNode(projectId, nodeId);
    return {};
  }

  /**
   * An unknown project and a project the caller cannot use both answer 403,
   * so the response never reveals whether someone else's project exists.
   */
  async requireRole(projectId: string, userId: string, roles: ProjectRole[]): Promise<ProjectRow> {
    const project = isUuid(projectId)
      ? await this.repository.findForMember(projectId, userId)
      : null;
    if (!project || !roles.includes(project.role)) {
      throw new ApiException(
        'PROJECT_FORBIDDEN',
        'You do not have access to this project',
        HttpStatus.FORBIDDEN,
      );
    }
    return project;
  }

  /**
   * Archived and trashed projects are read-only until restored. Status changes,
   * deletion, and sharing stay available so the owner can restore or cut access.
   */
  async requireEditable(
    projectId: string,
    userId: string,
    roles: ProjectRole[],
  ): Promise<ProjectRow> {
    const project = await this.requireRole(projectId, userId, roles);
    if (project.status !== 'active') {
      throw new ApiException(
        'PROJECT_STATE_CONFLICT',
        `The project is ${project.status}; restore it before editing`,
        HttpStatus.CONFLICT,
      );
    }
    return project;
  }
}

function defaultMainFile(title: string): string {
  const escaped = title.replace(/[\\{}$&#^_%~]/g, (char) =>
    char === '\\' ? '\\textbackslash{}' : `\\${char}{}`,
  );
  return [
    '\\documentclass{article}',
    // pdfLaTeX's default encoding has no glyphs for letters such as ệ or ữ, so a
    // Vietnamese title such as "Tài liệu chưa đặt tên" fails to compile.
    '\\usepackage[T5]{fontenc}',
    '',
    `\\title{${escaped}}`,
    '',
    '\\begin{document}',
    '\\maketitle',
    '',
    '\\section{Introduction}',
    '',
    '\\end{document}',
    '',
  ].join('\n');
}
