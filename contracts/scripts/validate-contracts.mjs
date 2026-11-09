import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import YAML from 'yaml';

const files = ['openapi.yaml', 'asyncapi.yaml'];
const requiredFrontendOperations = [
  'getFtisuConfiguration', 'startFtisuLogin', 'completeFtisuLogin', 'getFtisuSession',
  'refreshFtisuSession', 'logoutFtisuSession', 'loginFtisuDirect', 'registerFtisuStudent',
  'forgotFtisuPassword', 'resetFtisuPassword', 'changeFtisuPassword', 'getFtisuAccount', 'verifyFtisuSession',
  'register', 'login', 'refreshSession', 'logout', 'forgotPassword', 'resetPassword',
  'getMyProfile', 'updateMyProfile', 'listProjects', 'createProject', 'getProject',
  'deleteProject', 'renameProject', 'cloneProject', 'setProjectMainEntry',
  'setProjectStatus', 'getProjectTree', 'createProjectNode', 'renameProjectNode',
  'deleteProjectNode', 'getFileContent', 'updateFileContent', 'uploadProjectAsset',
  'getProjectAsset', 'compileProject', 'getCompileJob', 'getCompilePdf', 'listProjectMembers',
  'updateProjectMemberRole', 'removeProjectMember', 'listProjectInvitations',
  'inviteProjectMember', 'revokeProjectInvitation', 'getInvitationByToken',
  'acceptInvitation', 'declineInvitation', 'createCollaborationToken',
  'flushCollaborationProject', 'detectAiText', 'detectAiFile', 'reviewResearchDocument',
  'checkResearchPlagiarism', 'checkResearchGuideline', 'verifyResearchReferences',
  'generateResearchFigure', 'getAdminStats', 'listAdminUsers', 'setAdminUserStatus',
  'requestAdminPasswordReset', 'revokeAdminUserSessions', 'listAdminAuditLogs',
];
const httpMethods = new Set(['get', 'post', 'put', 'patch', 'delete', 'head', 'options', 'trace']);

function walkRefs(value, refs = []) {
  if (Array.isArray(value)) {
    value.forEach((item) => walkRefs(item, refs));
    return refs;
  }
  if (value && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) {
      if (key === '$ref' && typeof item === 'string') refs.push(item);
      else walkRefs(item, refs);
    }
  }
  return refs;
}

function resolveLocalRef(document, ref) {
  if (!ref.startsWith('#/')) return true;
  return ref.slice(2).split('/').reduce((value, segment) => {
    const key = segment.replaceAll('~1', '/').replaceAll('~0', '~');
    return value && Object.hasOwn(value, key) ? value[key] : undefined;
  }, document) !== undefined;
}

function validateOpenApi(document) {
  const errors = [];
  if (document.openapi !== '3.1.0') errors.push('expected OpenAPI 3.1.0');

  const operationIds = Object.values(document.paths ?? {}).flatMap((pathItem) =>
    Object.entries(pathItem ?? {})
      .filter(([method]) => httpMethods.has(method))
      .map(([, operation]) => operation.operationId)
      .filter(Boolean),
  );
  const duplicates = operationIds.filter((id, index) => operationIds.indexOf(id) !== index);
  const missing = requiredFrontendOperations.filter((id) => !operationIds.includes(id));
  if (duplicates.length) errors.push(`duplicate operationIds: ${[...new Set(duplicates)].join(', ')}`);
  if (missing.length) errors.push(`missing frontend operations: ${missing.join(', ')}`);
  if (operationIds.length !== requiredFrontendOperations.length) {
    errors.push(`expected ${requiredFrontendOperations.length} HTTP operations, found ${operationIds.length}`);
  }
  return errors;
}

function validateAsyncApi(document) {
  const errors = [];
  if (document.asyncapi !== '3.0.0') errors.push('expected AsyncAPI 3.0.0');
  if (!document['x-hocuspocus']?.documentNamePattern) {
    errors.push('missing Hocuspocus document-name contract');
  }
  return errors;
}

let failed = false;
for (const file of files) {
  const absolutePath = resolve(file);
  try {
    const document = YAML.parse(readFileSync(absolutePath, 'utf8'));
    const missing = walkRefs(document).filter((ref) => !resolveLocalRef(document, ref));
    const structuralErrors = file.endsWith('openapi.yaml')
      ? validateOpenApi(document)
      : validateAsyncApi(document);
    if (missing.length || structuralErrors.length) {
      failed = true;
      if (missing.length) {
        console.error(`${file}: unresolved references: ${[...new Set(missing)].join(', ')}`);
      }
      structuralErrors.forEach((error) => console.error(`${file}: ${error}`));
    } else {
      const suffix = file.endsWith('openapi.yaml')
        ? 'all local references and required frontend operations resolve'
        : 'all local references and realtime invariants resolve';
      console.log(`${file}: valid; ${suffix}`);
    }
  } catch (error) {
    failed = true;
    console.error(`${file}: ${error.message}`);
  }
}

if (failed) process.exitCode = 1;
