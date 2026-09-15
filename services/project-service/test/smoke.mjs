import { randomUUID } from 'node:crypto';

// Runs against the gateway of a running stack; see README "Quality checks".
// Creates three accounts, so it stays under the gateway's 10 sign-ins per minute.
const baseUrl = process.env.PROJECT_BASE_URL ?? 'http://localhost:3000/api';

async function call(method, path, token, body) {
  const isForm = body instanceof FormData;
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body && !isForm ? { 'content-type': 'application/json' } : {}),
    },
    body: body && !isForm ? JSON.stringify(body) : body,
  });
  const type = response.headers.get('content-type') ?? '';
  const payload = type.includes('application/json')
    ? await response.json()
    : Buffer.from(await response.arrayBuffer());
  return { status: response.status, type, body: payload };
}

async function ok(method, path, token, body) {
  const result = await call(method, path, token, body);
  if (result.status >= 400) {
    throw new Error(`${method} ${path} returned ${result.status}: ${JSON.stringify(result.body)}`);
  }
  return result.body;
}

const code = async (method, path, token, body) => (await call(method, path, token, body)).body.code;

async function account(fullName) {
  const email = `project-smoke-${randomUUID()}@example.com`;
  await ok('POST', '/auth/register', null, { fullName, email, password: 'InitialPass123!' });
  const login = await ok('POST', '/auth/login', null, { email, password: 'InitialPass123!' });
  return { email, id: login.userId, token: login.accessToken };
}

const owner = await account('Smoke Owner');
const editor = await account('Smoke Editor');
const stranger = await account('Smoke Stranger');

// Projects
const { projectId } = await ok('POST', '/projects', owner.token, { name: 'Smoke thesis' });
const detail = await ok('GET', `/projects/${projectId}`, owner.token);
const strangerReadCode = await code('GET', `/projects/${projectId}`, stranger.token);

// Tree and files
const tree = await ok('GET', `/projects/${projectId}/tree`, owner.token);
const { nodeId: imagesId } = await ok('POST', `/projects/${projectId}/nodes`, owner.token, {
  name: 'images',
  type: 'folder',
});
const duplicateNameCode = await code('POST', `/projects/${projectId}/nodes`, owner.token, {
  name: 'images',
  type: 'folder',
});
const mainPath = `/projects/${projectId}/files/${detail.mainNodeId}`;
await ok('PATCH', mainPath, owner.token, { content: 'saved once', baseRevision: 0 });
const staleSaveCode = await code('PATCH', mainPath, owner.token, { content: 'x', baseRevision: 0 });
const mainFile = await ok('GET', mainPath, owner.token);

// Assets
const png = Buffer.from('89504e470d0a1a0a', 'hex');
const form = new FormData();
form.append('parentId', imagesId);
form.append('file', new Blob([png], { type: 'image/png' }), 'figure.png');
const uploaded = await ok('POST', `/projects/${projectId}/assets`, owner.token, form);
const downloaded = await call(
  'GET',
  `/projects/${projectId}/assets/${uploaded.nodeId}`,
  owner.token,
);

// Clone copies the tree and the stored asset bytes
const { projectId: cloneId } = await ok('POST', `/projects/${projectId}/clone`, owner.token);
const cloneTree = await ok('GET', `/projects/${cloneId}/tree`, owner.token);
const clonedAsset = cloneTree.nodes.find((node) => node.type === 'asset');
const cloneDownload = await call(
  'GET',
  `/projects/${cloneId}/assets/${clonedAsset.id}`,
  owner.token,
);

// Renaming the main entry away from .tex clears it
const mainNodePath = `/projects/${projectId}/nodes/${detail.mainNodeId}`;
await ok('PATCH', mainNodePath, owner.token, { newName: 'main.txt' });
const afterRename = await ok('GET', `/projects/${projectId}`, owner.token);
await ok('PATCH', mainNodePath, owner.token, { newName: 'main.tex' });
await ok('PATCH', `/projects/${projectId}/main-entry`, owner.token, { nodeId: detail.mainNodeId });

// Sharing
const invitation = await ok('POST', `/projects/${projectId}/invitations`, owner.token, {
  email: editor.email,
  role: 'editor',
});
const invitationToken = invitation.inviteUrl.split('/').pop();
const landing = await ok('GET', `/invitations/${invitationToken}`, null);
const wrongAccountCode = await code(
  'POST',
  `/invitations/${invitationToken}/accept`,
  stranger.token,
);
await ok('POST', `/invitations/${invitationToken}/accept`, editor.token);
const shared = await ok('GET', '/projects?view=shared', editor.token);
await ok('PATCH', mainPath, editor.token, { content: 'saved by the editor' });
await ok('PATCH', `/projects/${projectId}/members/${editor.id}`, owner.token, { role: 'viewer' });
const viewerSaveCode = await code('PATCH', mainPath, editor.token, { content: 'x' });
const ownerDemoteCode = await code(
  'PATCH',
  `/projects/${projectId}/members/${owner.id}`,
  owner.token,
  {
    role: 'viewer',
  },
);

// Archived projects are read-only
await ok('PATCH', `/projects/${projectId}/status`, owner.token, { status: 'archived' });
const archivedSaveCode = await code('PATCH', mainPath, owner.token, { content: 'x' });
await ok('PATCH', `/projects/${projectId}/status`, owner.token, { status: 'active' });

// Deleting removes the asset, then the projects
await ok('DELETE', `/projects/${projectId}/nodes/${imagesId}`, owner.token);
const deletedAssetCode = await code(
  'GET',
  `/projects/${projectId}/assets/${uploaded.nodeId}`,
  owner.token,
);
await ok('DELETE', `/projects/${cloneId}`, owner.token);
await ok('DELETE', `/projects/${projectId}`, owner.token);
const deletedProjectCode = await code('GET', `/projects/${projectId}`, owner.token);

const results = {
  projectCreated: detail.currentUserRole === 'owner' && Boolean(detail.mainNodeId),
  strangerReadCode,
  treeHasRootAndMain: tree.nodes.length === 2,
  duplicateNameCode,
  staleSaveCode,
  savedRevision: mainFile.revision,
  assetPath: uploaded.path,
  assetBytesMatch: downloaded.type === 'image/png' && png.equals(downloaded.body),
  cloneAssetBytesMatch: png.equals(cloneDownload.body),
  mainEntryClearedByRename: !('mainNodeId' in afterRename),
  landingShowsOwner: landing.inviterName === 'Smoke Owner' && landing.status === 'pending',
  wrongAccountCode,
  sharedWithOwnerName: shared.projects[0]?.ownerName === 'Smoke Owner',
  viewerSaveCode,
  ownerDemoteCode,
  archivedSaveCode,
  deletedAssetCode,
  deletedProjectCode,
};

const expected = {
  projectCreated: true,
  strangerReadCode: 'PROJECT_FORBIDDEN',
  treeHasRootAndMain: true,
  duplicateNameCode: 'NODE_NAME_CONFLICT',
  staleSaveCode: 'FILE_REVISION_CONFLICT',
  savedRevision: 1,
  assetPath: 'images/figure.png',
  assetBytesMatch: true,
  cloneAssetBytesMatch: true,
  mainEntryClearedByRename: true,
  landingShowsOwner: true,
  wrongAccountCode: 'INVITATION_EMAIL_MISMATCH',
  sharedWithOwnerName: true,
  viewerSaveCode: 'PROJECT_FORBIDDEN',
  ownerDemoteCode: 'MEMBER_STATE_CONFLICT',
  archivedSaveCode: 'PROJECT_STATE_CONFLICT',
  deletedAssetCode: 'NODE_NOT_FOUND',
  deletedProjectCode: 'PROJECT_FORBIDDEN',
};

if (JSON.stringify(results) !== JSON.stringify(expected)) {
  throw new Error(`Smoke test assertions failed: ${JSON.stringify(results)}`);
}

console.log(JSON.stringify(results));
