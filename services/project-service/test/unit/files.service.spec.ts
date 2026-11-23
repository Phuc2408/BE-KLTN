import { Readable } from 'node:stream';
import { strFromU8, unzipSync } from 'fflate';
import type { AssetStorage } from '../../src/modules/projects/asset-storage';
import type { FileRow, FilesRepository } from '../../src/modules/files/files.repository';
import { FilesService, zipFileName } from '../../src/modules/files/files.service';
import type {
  ProjectRole,
  ProjectRow,
  ProjectStatus,
} from '../../src/modules/projects/interfaces/project.interface';
import type { ProjectsRepository } from '../../src/modules/projects/projects.repository';
import { ProjectsService } from '../../src/modules/projects/projects.service';
import { ApiException } from '../../src/shared/http';

const PROJECT_ID = 'a1b2c3d4-1111-4111-8111-111111111111';
const USER_ID = 'e5f6a7b8-2222-4222-8222-222222222222';
const ROOT_ID = 'b2c3d4e5-4444-4444-8444-444444444444';
const NODE_ID = 'c3d4e5f6-3333-4333-8333-333333333333';

type FakeRepository = Record<keyof FilesRepository, jest.Mock>;
type FakeStorage = Record<keyof AssetStorage, jest.Mock>;

function node(overrides: Partial<FileRow> = {}): FileRow {
  return {
    id: NODE_ID,
    name: 'main.tex',
    type: 'file',
    content: 'hello',
    revision: 3,
    contentType: null,
    ...overrides,
  };
}

/** The real role and state checks, fed by a project the caller holds `role` in. */
function setup(
  role: ProjectRole,
  status: ProjectStatus = 'active',
): { service: FilesService; repository: FakeRepository; storage: FakeStorage } {
  const project = { id: PROJECT_ID, title: 'Thesis', rootNodeId: ROOT_ID, role, status } as ProjectRow;
  const storage: FakeStorage = {
    put: jest.fn(),
    get: jest.fn().mockResolvedValue(Readable.from(['bytes'])),
    copy: jest.fn(),
    remove: jest.fn(),
    downloadUrl: jest.fn(),
  };
  const projects = new ProjectsService(
    { findForMember: jest.fn().mockResolvedValue(project) } as unknown as ProjectsRepository,
    storage as unknown as AssetStorage,
  );
  const repository: FakeRepository = {
    listNodes: jest.fn().mockResolvedValue([]),
    findNode: jest.fn().mockResolvedValue(node()),
    createNode: jest.fn().mockResolvedValue('new-node'),
    renameNode: jest.fn().mockResolvedValue(true),
    deleteNode: jest.fn(),
    assetIdsUnder: jest.fn().mockResolvedValue(['asset-1']),
    nodePath: jest.fn().mockResolvedValue('images/figure.png'),
    listCompileSource: jest.fn(),
    listArchive: jest.fn().mockResolvedValue([]),
    updateFile: jest.fn().mockResolvedValue(true),
  };
  return {
    service: new FilesService(
      projects,
      repository as unknown as FilesRepository,
      storage as unknown as AssetStorage,
    ),
    repository,
    storage,
  };
}

function upload(originalname: string, bytes = 'png-bytes'): Express.Multer.File {
  return {
    originalname,
    mimetype: 'image/png',
    buffer: Buffer.from(bytes),
    size: bytes.length,
  } as Express.Multer.File;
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

  it('stores an uploaded asset and returns its path from the root', async () => {
    const { service, repository, storage } = setup('editor');
    expect(await service.uploadAsset(PROJECT_ID, USER_ID, upload('figure.png'), undefined)).toEqual(
      {
        nodeId: 'new-node',
        name: 'figure.png',
        path: 'images/figure.png',
      },
    );
    expect(repository.createNode).toHaveBeenCalledWith(
      PROJECT_ID,
      ROOT_ID,
      'figure.png',
      'asset',
      'image/png',
    );
    expect(storage.put).toHaveBeenCalledWith('new-node', Buffer.from('png-bytes'), 'image/png');
  });

  it('decodes a UTF-8 file name sent as latin1', async () => {
    const { service, repository } = setup('editor');
    const latin1 = Buffer.from('hình ảnh.png', 'utf8').toString('latin1');
    await service.uploadAsset(PROJECT_ID, USER_ID, upload(latin1), undefined);
    expect(repository.createNode).toHaveBeenCalledWith(
      PROJECT_ID,
      ROOT_ID,
      'hình ảnh.png',
      'asset',
      'image/png',
    );
  });

  it('rejects a missing file, a bad name, and a viewer', async () => {
    const { service, storage } = setup('editor');
    expect(await errorCode(service.uploadAsset(PROJECT_ID, USER_ID, undefined, undefined))).toBe(
      'VALIDATION_FAILED',
    );
    expect(await errorCode(service.uploadAsset(PROJECT_ID, USER_ID, upload('..'), undefined))).toBe(
      'VALIDATION_FAILED',
    );
    const viewer = setup('viewer').service;
    expect(
      await errorCode(viewer.uploadAsset(PROJECT_ID, USER_ID, upload('a.png'), undefined)),
    ).toBe('PROJECT_FORBIDDEN');
    expect(storage.put).not.toHaveBeenCalled();
  });

  it('does not store bytes when the name is taken', async () => {
    const { service, repository, storage } = setup('editor');
    repository.createNode.mockResolvedValue(null);
    expect(
      await errorCode(service.uploadAsset(PROJECT_ID, USER_ID, upload('a.png'), undefined)),
    ).toBe('NODE_NAME_CONFLICT');
    expect(storage.put).not.toHaveBeenCalled();
  });

  it('removes the node when storing the bytes fails', async () => {
    const { service, repository, storage } = setup('editor');
    storage.put.mockRejectedValue(new Error('storage down'));
    expect(
      await errorCode(service.uploadAsset(PROJECT_ID, USER_ID, upload('a.png'), undefined)),
    ).toBe('UNEXPECTED_ERROR');
    expect(repository.deleteNode).toHaveBeenCalledWith(PROJECT_ID, 'new-node');
  });

  it('serves only asset nodes that still have their bytes', async () => {
    const { service, repository, storage } = setup('viewer');
    expect(await errorCode(service.getAsset(PROJECT_ID, USER_ID, NODE_ID))).toBe('NODE_NOT_FOUND');

    repository.findNode.mockResolvedValue(
      node({ type: 'asset', name: 'a.png', content: null, contentType: 'image/png' }),
    );
    expect(await service.getAsset(PROJECT_ID, USER_ID, NODE_ID)).toMatchObject({
      name: 'a.png',
      contentType: 'image/png',
    });

    storage.get.mockResolvedValue(null);
    expect(await errorCode(service.getAsset(PROJECT_ID, USER_ID, NODE_ID))).toBe('NODE_NOT_FOUND');
  });

  it('removes the stored assets of a deleted folder', async () => {
    const { service, repository, storage } = setup('editor');
    repository.findNode.mockResolvedValue(node({ type: 'folder', content: null }));
    await service.deleteNode(PROJECT_ID, USER_ID, NODE_ID);
    expect(repository.assetIdsUnder).toHaveBeenCalledWith(PROJECT_ID, NODE_ID);
    expect(storage.remove).toHaveBeenCalledWith(['asset-1']);
  });

  it('points pdfUrl at the latest PDF and shows the latest error beside it', async () => {
    const { service } = setup('viewer');
    expect(await service.getFile(PROJECT_ID, USER_ID, NODE_ID)).toMatchObject({
      pdfUrl: '',
      lastError: '',
    });

    const withBuilds = new FilesService(
      new ProjectsService(
        {
          findForMember: jest.fn().mockResolvedValue({
            id: PROJECT_ID,
            role: 'viewer',
            status: 'active',
            lastPdfJobId: 'job-ok',
            lastCompileError: 'Undefined control sequence',
          }),
        } as unknown as ProjectsRepository,
        {} as AssetStorage,
      ),
      { findNode: jest.fn().mockResolvedValue(node()) } as unknown as FilesRepository,
      {} as AssetStorage,
    );
    expect(await withBuilds.getFile(PROJECT_ID, USER_ID, NODE_ID)).toMatchObject({
      pdfUrl: `/projects/${PROJECT_ID}/compilations/job-ok/pdf`,
      lastError: 'Undefined control sequence',
    });
  });

  it('lets any member download the project as a ZIP laid out as in the editor', async () => {
    const { service, repository, storage } = setup('viewer', 'trashed');
    repository.listArchive.mockResolvedValue([
      { id: 'n1', type: 'folder', content: null, path: 'empty' },
      { id: 'n2', type: 'folder', content: null, path: 'images' },
      { id: 'n3', type: 'asset', content: null, path: 'images/figure.png' },
      { id: 'n4', type: 'asset', content: null, path: 'images/lost.png' },
      { id: 'n5', type: 'file', content: '\\section{Mở đầu}', path: 'main.tex' },
    ]);
    storage.get.mockImplementation((id: string) =>
      Promise.resolve(id === 'n3' ? Readable.from([Buffer.from('png-bytes')]) : null),
    );

    const { fileName, bytes } = await service.zip(PROJECT_ID, USER_ID);
    expect(fileName).toBe('Thesis.zip');
    const methods: Record<string, number> = {};
    const files = unzipSync(bytes, {
      filter: (file) => {
        methods[file.name] = file.compression;
        return true;
      },
    });
    // The asset whose bytes are gone is left out; the empty folder stays.
    expect(Object.keys(files)).toEqual(['empty/', 'images/', 'images/figure.png', 'main.tex']);
    expect(strFromU8(files['main.tex'])).toBe('\\section{Mở đầu}');
    expect(strFromU8(files['images/figure.png'])).toBe('png-bytes');
    // Text is deflated; assets, mostly compressed already, are stored.
    expect(methods['main.tex']).toBe(8);
    expect(methods['images/figure.png']).toBe(0);
  });

  it('names the ZIP after the project without characters a file name cannot hold', () => {
    expect(zipFileName('Luận văn: AI/ML?')).toBe('Luận văn AI ML.zip');
    expect(zipFileName('  draft. ')).toBe('draft.zip');
    expect(zipFileName('<>')).toBe('project.zip');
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
