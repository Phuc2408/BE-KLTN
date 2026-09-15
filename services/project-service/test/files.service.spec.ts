import type { FileRow, FilesRepository } from '../src/modules/projects/files.repository';
import { FilesService } from '../src/modules/projects/files.service';
import type {
  ProjectRole,
  ProjectRow,
  ProjectsRepository,
  ProjectStatus,
} from '../src/modules/projects/projects.repository';
import { ProjectsService } from '../src/modules/projects/projects.service';
import { ApiException } from '../src/shared/http';

const PROJECT_ID = 'a1b2c3d4-1111-4111-8111-111111111111';
const USER_ID = 'e5f6a7b8-2222-4222-8222-222222222222';
const ROOT_ID = 'b2c3d4e5-4444-4444-8444-444444444444';
const NODE_ID = 'c3d4e5f6-3333-4333-8333-333333333333';

type FakeRepository = Record<keyof FilesRepository, jest.Mock>;

function node(overrides: Partial<FileRow> = {}): FileRow {
  return {
    id: NODE_ID,
    name: 'main.tex',
    type: 'file',
    content: 'hello',
    revision: 3,
    ...overrides,
  };
}

/** The real role and state checks, fed by a project the caller holds `role` in. */
function setup(
  role: ProjectRole,
  status: ProjectStatus = 'active',
): { service: FilesService; repository: FakeRepository } {
  const project = { id: PROJECT_ID, rootNodeId: ROOT_ID, role, status } as ProjectRow;
  const projects = new ProjectsService({
    findForMember: jest.fn().mockResolvedValue(project),
  } as unknown as ProjectsRepository);
  const repository: FakeRepository = {
    listNodes: jest.fn().mockResolvedValue([]),
    findNode: jest.fn().mockResolvedValue(node()),
    createNode: jest.fn().mockResolvedValue('new-node'),
    renameNode: jest.fn().mockResolvedValue(true),
    deleteNode: jest.fn(),
    updateFile: jest.fn().mockResolvedValue(true),
  };
  return {
    service: new FilesService(projects, repository as unknown as FilesRepository),
    repository,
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

describe('FilesService', () => {
  it('lets a viewer read a file but not change the tree or save', async () => {
    const { service, repository } = setup('viewer');
    expect(await service.getFile(PROJECT_ID, USER_ID, NODE_ID)).toMatchObject({
      fileName: 'main.tex',
      content: 'hello',
      revision: 3,
    });
    const input = { name: 'a.tex', type: 'file' } as const;
    expect(await errorCode(service.createNode(PROJECT_ID, USER_ID, input))).toBe(
      'PROJECT_FORBIDDEN',
    );
    expect(
      await errorCode(service.updateFile(PROJECT_ID, USER_ID, NODE_ID, { content: 'x' })),
    ).toBe('PROJECT_FORBIDDEN');
    expect(await errorCode(service.deleteNode(PROJECT_ID, USER_ID, NODE_ID))).toBe(
      'PROJECT_FORBIDDEN',
    );
    expect(repository.updateFile).not.toHaveBeenCalled();
  });

  it.each(['archived', 'trashed'] as const)(
    'keeps a %s project readable but not editable',
    async (status) => {
      const { service, repository } = setup('owner', status);
      expect(await service.getFile(PROJECT_ID, USER_ID, NODE_ID)).toMatchObject({
        content: 'hello',
      });
      const results = await Promise.all([
        errorCode(service.createNode(PROJECT_ID, USER_ID, { name: 'a.tex', type: 'file' })),
        errorCode(service.renameNode(PROJECT_ID, USER_ID, NODE_ID, 'b.tex')),
        errorCode(service.deleteNode(PROJECT_ID, USER_ID, NODE_ID)),
        errorCode(service.updateFile(PROJECT_ID, USER_ID, NODE_ID, { content: 'x' })),
      ]);
      expect(new Set(results)).toEqual(new Set(['PROJECT_STATE_CONFLICT']));
      expect(repository.updateFile).not.toHaveBeenCalled();
    },
  );

  it('checks the role before the project state', async () => {
    const { service } = setup('viewer', 'trashed');
    expect(
      await errorCode(service.updateFile(PROJECT_ID, USER_ID, NODE_ID, { content: 'x' })),
    ).toBe('PROJECT_FORBIDDEN');
  });

  it('creates a node under the root when no parent is given', async () => {
    const { service, repository } = setup('editor');
    await service.createNode(PROJECT_ID, USER_ID, { name: 'a.tex', type: 'file' });
    expect(repository.createNode).toHaveBeenCalledWith(PROJECT_ID, ROOT_ID, 'a.tex', 'file');
  });

  it('rejects a parent that is a file', async () => {
    const { service, repository } = setup('editor');
    const input = { name: 'a.tex', type: 'file', parentId: NODE_ID } as const;
    expect(await errorCode(service.createNode(PROJECT_ID, USER_ID, input))).toBe('NODE_NOT_FOUND');
    expect(repository.createNode).not.toHaveBeenCalled();
  });

  it('reports a sibling name clash as a conflict', async () => {
    const { service, repository } = setup('editor');
    repository.createNode.mockResolvedValue(null);
    repository.renameNode.mockResolvedValue(false);
    const input = { name: 'main.tex', type: 'file' } as const;
    expect(await errorCode(service.createNode(PROJECT_ID, USER_ID, input))).toBe(
      'NODE_NAME_CONFLICT',
    );
    expect(await errorCode(service.renameNode(PROJECT_ID, USER_ID, NODE_ID, 'x.tex'))).toBe(
      'NODE_NAME_CONFLICT',
    );
  });

  it('does not rename or delete the project root', async () => {
    const { service, repository } = setup('owner');
    repository.findNode.mockResolvedValue(node({ id: ROOT_ID, type: 'project' }));
    expect(await errorCode(service.renameNode(PROJECT_ID, USER_ID, ROOT_ID, 'x'))).toBe(
      'PROJECT_STATE_CONFLICT',
    );
    expect(await errorCode(service.deleteNode(PROJECT_ID, USER_ID, ROOT_ID))).toBe(
      'PROJECT_STATE_CONFLICT',
    );
    expect(repository.deleteNode).not.toHaveBeenCalled();
  });

  it('answers 404 for a folder read as a file and for a malformed node id', async () => {
    const { service, repository } = setup('owner');
    repository.findNode.mockResolvedValue(node({ type: 'folder', content: null }));
    expect(await errorCode(service.getFile(PROJECT_ID, USER_ID, NODE_ID))).toBe('NODE_NOT_FOUND');
    expect(await errorCode(service.getFile(PROJECT_ID, USER_ID, 'nope'))).toBe('NODE_NOT_FOUND');
  });

  it('rejects a save based on an outdated revision', async () => {
    const { service, repository } = setup('editor');
    repository.updateFile.mockResolvedValue(false);
    const input = { content: 'new', baseRevision: 1 };
    expect(await errorCode(service.updateFile(PROJECT_ID, USER_ID, NODE_ID, input))).toBe(
      'FILE_REVISION_CONFLICT',
    );
    expect(repository.updateFile).toHaveBeenCalledWith(PROJECT_ID, NODE_ID, 'new', 1);
  });
});
