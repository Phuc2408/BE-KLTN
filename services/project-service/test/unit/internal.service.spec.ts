import type { ExecutionContext } from '@nestjs/common';
import type { AssetStorage } from '../../src/modules/projects/asset-storage';
import type { CompileSourceNode, FilesRepository } from '../../src/modules/files/files.repository';
import { InternalTokenGuard } from '../../src/modules/internal/guards/internal-token.guard';
import { InternalService } from '../../src/modules/internal/internal.service';
import type { ProjectsRepository } from '../../src/modules/projects/projects.repository';
import { ApiException } from '../../src/shared/http';

const PROJECT_ID = 'a1b2c3d4-1111-4111-8111-111111111111';
const USER_ID = 'e5f6a7b8-2222-4222-8222-222222222222';
const MAIN_ID = 'c3d4e5f6-3333-4333-8333-333333333333';

const NODES: CompileSourceNode[] = [
  { id: 'fig', type: 'asset', content: null, path: 'images/figure.png' },
  { id: MAIN_ID, type: 'file', content: '\\documentclass{article}', path: 'main.tex' },
  { id: 'intro', type: 'file', content: null, path: 'chapters/intro.tex' },
];

function setup(): {
  service: InternalService;
  projects: Record<string, jest.Mock>;
  files: Record<string, jest.Mock>;
} {
  const projects = {
    findForMember: jest.fn().mockResolvedValue({ role: 'editor', status: 'archived' }),
    findMainNodeId: jest.fn().mockResolvedValue({ mainNodeId: MAIN_ID }),
    recordCompileResult: jest.fn().mockResolvedValue(true),
  };
  const files = { listCompileSource: jest.fn().mockResolvedValue(NODES) };
  const storage = {
    downloadUrl: jest.fn((id: string) => Promise.resolve(`http://minio:9000/assets/${id}?sig`)),
  };
  return {
    service: new InternalService(
      projects as unknown as ProjectsRepository,
      files as unknown as FilesRepository,
      storage as unknown as AssetStorage,
    ),
    projects,
    files,
  };
}

async function errorCode(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
    return 'NO_ERROR';
  } catch (error) {
    return error instanceof ApiException ? error.code : 'UNEXPECTED_ERROR';
  }
}

describe('InternalService', () => {
  it('reports a member role and project status', async () => {
    const { service } = setup();
    expect(await service.access(PROJECT_ID, USER_ID)).toEqual({
      role: 'editor',
      status: 'archived',
    });
  });

  it('answers 404 for a non-member or a malformed id without querying', async () => {
    const { service, projects } = setup();
    projects.findForMember.mockResolvedValue(null);
    expect(await errorCode(service.access(PROJECT_ID, USER_ID))).toBe('PROJECT_NOT_FOUND');
    projects.findForMember.mockClear();
    expect(await errorCode(service.access(PROJECT_ID, 'not-a-uuid'))).toBe('PROJECT_NOT_FOUND');
    expect(projects.findForMember).not.toHaveBeenCalled();
  });

  it('returns text files with content and assets with download URLs', async () => {
    const { service } = setup();
    expect(await service.compileSource(PROJECT_ID)).toEqual({
      projectId: PROJECT_ID,
      mainPath: 'main.tex',
      files: [
        { path: 'main.tex', content: '\\documentclass{article}' },
        { path: 'chapters/intro.tex', content: '' },
      ],
      assets: [{ path: 'images/figure.png', downloadUrl: 'http://minio:9000/assets/fig?sig' }],
    });
  });

  it('refuses to build a project without a main entry', async () => {
    const { service, projects } = setup();
    projects.findMainNodeId.mockResolvedValue({ mainNodeId: null });
    expect(await errorCode(service.compileSource(PROJECT_ID))).toBe('INVALID_MAIN_ENTRY');
  });

  it('records a result and answers 404 for an unknown project', async () => {
    const { service, projects } = setup();
    const result = {
      jobId: MAIN_ID,
      status: 'failed' as const,
      finishedAt: '2026-09-15T10:00:00Z',
    };
    await service.recordCompileResult(PROJECT_ID, result);
    expect(projects.recordCompileResult).toHaveBeenCalledWith(PROJECT_ID, result);

    projects.recordCompileResult.mockResolvedValue(false);
    expect(await errorCode(service.recordCompileResult(PROJECT_ID, result))).toBe(
      'PROJECT_NOT_FOUND',
    );
  });
});

describe('InternalTokenGuard', () => {
  const token = 'an-internal-token-that-is-at-least-32-characters';
  const contextWith = (header: string | undefined): ExecutionContext =>
    ({
      switchToHttp: () => ({ getRequest: () => ({ header: () => header }) }),
    }) as unknown as ExecutionContext;

  beforeAll(() => {
    process.env.INTERNAL_API_TOKEN = token;
  });

  it('admits the shared token and rejects anything else', () => {
    const guard = new InternalTokenGuard();
    expect(guard.canActivate(contextWith(token))).toBe(true);
    for (const header of [undefined, '', `${token}x`, token.replace('a', 'b')]) {
      expect(() => guard.canActivate(contextWith(header))).toThrow(ApiException);
    }
  });
});
