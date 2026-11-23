import type { AuthenticatedUser } from '../../src/shared/auth/current-user.decorator';
import type { AssetStorage } from '../../src/modules/projects/asset-storage';
import type {
  ProjectRole,
  ProjectRow,
} from '../../src/modules/projects/interfaces/project.interface';
import type {
  ProjectFilter,
  ProjectsRepository,
} from '../../src/modules/projects/projects.repository';
import { ProjectsService } from '../../src/modules/projects/projects.service';
import { ApiException } from '../../src/shared/http';

const PROJECT_ID = 'a1b2c3d4-1111-4111-8111-111111111111';
const USER_ID = 'e5f6a7b8-2222-4222-8222-222222222222';
const MAIN_ID = 'c3d4e5f6-3333-4333-8333-333333333333';
const USER: AuthenticatedUser = { id: USER_ID, name: 'Nguyen Van A', email: 'a@example.com' };

function project(role: ProjectRole): ProjectRow {
  return {
    id: PROJECT_ID,
    title: 'Thesis',
    status: 'active',
    rootNodeId: 'root',
    mainNodeId: MAIN_ID,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-02T00:00:00.000Z'),
    role,
    ownerName: 'Project Owner',
    lastPdfJobId: null,
    lastCompileError: null,
  };
}

type FakeRepository = Record<keyof ProjectsRepository, jest.Mock>;

function setup(role: ProjectRole | null): {
  service: ProjectsService;
  repository: FakeRepository;
  storage: { copy: jest.Mock; remove: jest.Mock };
} {
  const repository: FakeRepository = {
    listForMember: jest.fn().mockResolvedValue([]),
    findForMember: jest.fn().mockResolvedValue(role ? project(role) : null),
    create: jest.fn().mockResolvedValue(PROJECT_ID),
    clone: jest.fn().mockResolvedValue({
      projectId: 'clone-id',
      assetCopies: [{ from: 'asset-a', to: 'asset-b' }],
    }),
    assetIds: jest.fn().mockResolvedValue(['asset-a']),
    findMainNodeId: jest.fn(),
    recordCompileResult: jest.fn(),
    delete: jest.fn(),
    rename: jest.fn(),
    setStatus: jest.fn(),
    findNode: jest.fn().mockResolvedValue({ id: MAIN_ID, name: 'main.tex', type: 'file' }),
    setMainNode: jest.fn(),
  };
  const storage = { copy: jest.fn(), remove: jest.fn() };
  return {
    service: new ProjectsService(
      repository as unknown as ProjectsRepository,
      storage as unknown as AssetStorage,
    ),
    repository,
    storage,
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

describe('ProjectsService', () => {
  it('returns 403 for a project the caller is not a member of', async () => {
    const { service } = setup(null);
    expect(await errorCode(service.get(PROJECT_ID, USER_ID))).toBe('PROJECT_FORBIDDEN');
  });

  it('returns 403 for a malformed project id without querying', async () => {
    const { service, repository } = setup('owner');
    expect(await errorCode(service.get('not-a-uuid', USER_ID))).toBe('PROJECT_FORBIDDEN');
    expect(repository.findForMember).not.toHaveBeenCalled();
  });

  it('keeps a trashed project renameable only after restoring it', async () => {
    const { service, repository } = setup('owner');
    repository.findForMember.mockResolvedValue({ ...project('owner'), status: 'trashed' });
    expect(await errorCode(service.rename(PROJECT_ID, USER_ID, 'New'))).toBe(
      'PROJECT_STATE_CONFLICT',
    );
    expect(await service.setStatus(PROJECT_ID, USER_ID, 'active')).toEqual({});
    expect(repository.rename).not.toHaveBeenCalled();
  });

  it.each(['editor', 'viewer'] as const)('lets only the owner delete, not a %s', async (role) => {
    const { service, repository } = setup(role);
    expect(await errorCode(service.delete(PROJECT_ID, USER_ID))).toBe('PROJECT_FORBIDDEN');
    expect(await errorCode(service.rename(PROJECT_ID, USER_ID, 'New'))).toBe('PROJECT_FORBIDDEN');
    expect(await errorCode(service.setStatus(PROJECT_ID, USER_ID, 'trashed'))).toBe(
      'PROJECT_FORBIDDEN',
    );
    expect(repository.delete).not.toHaveBeenCalled();
  });

  it('lets a viewer clone the project as its owner', async () => {
    const { service, repository } = setup('viewer');
    expect(await service.clone(PROJECT_ID, USER)).toEqual({ projectId: 'clone-id' });
    expect(repository.clone).toHaveBeenCalledWith(PROJECT_ID, USER, 'Thesis (copy)', MAIN_ID);
  });

  it('copies stored assets for a clone and removes the clone if copying fails', async () => {
    const { service, repository, storage } = setup('owner');
    storage.copy.mockRejectedValue(new Error('storage down'));
    expect(await errorCode(service.clone(PROJECT_ID, USER))).toBe('UNEXPECTED_ERROR');
    expect(storage.copy).toHaveBeenCalledWith([{ from: 'asset-a', to: 'asset-b' }]);
    expect(repository.delete).toHaveBeenCalledWith('clone-id');
    expect(storage.remove).toHaveBeenCalledWith(['asset-b']);
  });

  it('removes stored assets after deleting a project', async () => {
    const { service, storage } = setup('owner');
    await service.delete(PROJECT_ID, USER_ID);
    expect(storage.remove).toHaveBeenCalledWith(['asset-a']);
  });

  it('points the project detail at the latest PDF once there is one', async () => {
    const { service, repository } = setup('viewer');
    expect(await service.get(PROJECT_ID, USER_ID)).not.toHaveProperty('pdfUrl');

    repository.findForMember.mockResolvedValue({ ...project('viewer'), lastPdfJobId: 'job-ok' });
    expect(await service.get(PROJECT_ID, USER_ID)).toMatchObject({
      pdfUrl: `/projects/${PROJECT_ID}/compilations/job-ok/pdf`,
    });
  });

  it('names the owner only on projects shared with the caller', async () => {
    const { service, repository } = setup('owner');
    repository.listForMember.mockResolvedValue([project('owner'), project('editor')]);
    const { projects } = await service.list(USER_ID, { view: 'all' });
    expect(projects).toEqual([
      expect.not.objectContaining({ ownerName: expect.anything() as unknown }),
      expect.objectContaining({ access: 'shared', ownerName: 'Project Owner' }),
    ]);
  });

  it('rejects a main entry that is not a .tex file', async () => {
    const { service, repository } = setup('editor');
    repository.findNode.mockResolvedValue({ id: MAIN_ID, name: 'figure.png', type: 'asset' });
    expect(await errorCode(service.setMainEntry(PROJECT_ID, USER_ID, MAIN_ID))).toBe(
      'INVALID_MAIN_ENTRY',
    );
    expect(repository.setMainNode).not.toHaveBeenCalled();
  });

  it('does not let a viewer change the main entry', async () => {
    const { service } = setup('viewer');
    expect(await errorCode(service.setMainEntry(PROJECT_ID, USER_ID, MAIN_ID))).toBe(
      'PROJECT_FORBIDDEN',
    );
  });

  it.each([
    ['all', { status: undefined, sharedOnly: false }],
    ['shared', { status: undefined, sharedOnly: true }],
    ['trashed', { status: 'trashed', sharedOnly: false }],
  ] as const)('maps view=%s to a repository filter', async (view, expected) => {
    const { service, repository } = setup('owner');
    await service.list(USER_ID, { view, search: '' });
    expect(repository.listForMember).toHaveBeenCalledWith(USER_ID, {
      ...expected,
      search: undefined,
    } satisfies ProjectFilter);
  });

  it('escapes LaTeX special characters in the default main file', async () => {
    const { service, repository } = setup(null);
    await service.create(USER, 'R&D 100%');
    expect(repository.create).toHaveBeenCalledWith(
      USER,
      'R&D 100%',
      expect.stringContaining('\\title{R\\&{}D 100\\%{}}'),
    );
  });

  it('sets up Vietnamese letters in the default main file before the title', async () => {
    const { service, repository } = setup(null);
    await service.create(USER, 'Tài liệu chưa đặt tên');
    const [, , content] = repository.create.mock.calls[0] as [AuthenticatedUser, string, string];
    expect(content).toContain('\\title{Tài liệu chưa đặt tên}');
    expect(content.indexOf('\\usepackage[T5]{fontenc}')).toBeGreaterThan(-1);
    expect(content.indexOf('\\usepackage[T5]{fontenc}')).toBeLessThan(content.indexOf('\\begin{document}'));
  });
});
