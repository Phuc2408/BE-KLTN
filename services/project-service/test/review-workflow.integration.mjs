/** Isolated PostgreSQL + real identity/gateway/project HTTP integration.
 * Uses only explicitly named temporary databases and in-memory PDF storage.
 * Never connects to the application's existing databases or real FTISU.
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readdirSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { fakeFtisu } from './fake-ftisu.mjs';

const projectDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const identityDir = resolve(projectDir, '../identity-service');
const gatewayDir = resolve(projectDir, '../api-gateway');
const projectRequire = createRequire(resolve(projectDir, 'package.json'));
const identityRequire = createRequire(resolve(identityDir, 'package.json'));
const gatewayRequire = createRequire(resolve(gatewayDir, 'package.json'));
const { Client } = projectRequire('pg');
const { DataSource } = projectRequire('typeorm');
const database = {
  host: '127.0.0.1',
  port: Number(process.env.REVIEW_TEST_PG_PORT ?? 15432),
  user: 'aio_contract_test',
  password: 'local-ephemeral-test-only',
};
const suffix = `${Date.now()}_${Math.random().toString(16).slice(2, 8)}`;
const names = ['identity', 'project', 'identity_upgrade', 'project_upgrade'].map(
  (kind) => `aio_review_${kind}_${suffix}`,
);
const apps = [];
const pools = [];
const created = [];
const messages = [];
const secret = 'isolated-review-test-signing-secret-longer-than-32-characters';
let gatewayUrl;
let identityUrl;
let provider;

function check(value, message) {
  assert.ok(value, message);
}
async function connection(name) {
  const client = new Client({ ...database, database: name });
  await client.connect();
  pools.push(client);
  return client;
}
async function migrate(name, serviceDir, legacy = false) {
  const files = readdirSync(resolve(serviceDir, 'migrations'))
    .filter((file) => file.endsWith('.cjs'))
    .sort();
  // Upgrade from the pre-auth/review schema even as later migrations are added.
  const boundary = serviceDir === identityDir ? 4 : 8;
  const selected = legacy ? files.filter((file) => Number(file.slice(0, 3)) < boundary) : files;
  const migrations = selected.map((file) =>
    projectRequire(resolve(serviceDir, 'migrations', file)),
  );
  const source = new DataSource({
    type: 'postgres',
    host: database.host,
    port: database.port,
    username: database.user,
    password: database.password,
    database: name,
    migrations,
    migrationsTableName: serviceDir === identityDir ? 'identity_migrations' : 'project_migrations',
    synchronize: false,
  });
  await source.initialize();
  try {
    await source.runMigrations();
  } finally {
    await source.destroy();
  }
}

async function json(method, path, actor, body, expected = 200, base = gatewayUrl) {
  const headers = {
    ...(actor?.token ? { authorization: `Bearer ${actor.token}` } : {}),
    ...(actor?.cookie ? { cookie: actor.cookie, origin: 'http://localhost:5173' } : {}),
  };
  let payload;
  if (body instanceof FormData) payload = body;
  else if (body !== undefined) {
    headers['content-type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  const response = await fetch(`${base}/api${path}`, {
    method,
    headers,
    body: payload,
    redirect: 'manual',
  });
  const text = await response.text();
  let result;
  try {
    result = text ? JSON.parse(text) : {};
  } catch {
    result = {};
  }
  if (response.status !== expected)
    throw new Error(
      `${method} ${path}: expected ${expected}, got ${response.status} (${result.error?.code ?? result.code ?? 'no-code'})`,
    );
  return result;
}

function pdfForm(label) {
  const bytes = Buffer.from(`%PDF-1.4\n%${label}\n1 0 obj\n<< /Type /Page >>\nendobj\n%%EOF\n`);
  const form = new FormData();
  form.append('pdf', new Blob([bytes], { type: 'application/pdf' }), `${label}.pdf`);
  return form;
}

async function register(name, roles = ['Student'], fullName = name) {
  const email = `${name}-${suffix}@example.com`;
  await json(
    'POST',
    '/v1/auth/register',
    null,
    {
      client_id: 'aio-local',
      student_code: `${name}-${suffix}`,
      email_kind: 'PERSONAL',
      personal_email: email,
      full_name: fullName,
      password: 'test-password-123',
      confirm_password: 'test-password-123',
    },
    200,
    identityUrl,
  );
  const login = await json(
    'POST',
    '/v1/auth/login',
    null,
    { client_id: 'aio-local', email, password: 'test-password-123' },
    200,
    identityUrl,
  );
  const id = login.data.user.id;
  check(
    login.data.user.full_name === fullName,
    'Canonical full_name must not be truncated into legacy name columns',
  );
  await identityDb.query('UPDATE accounts SET identity_roles=$2::jsonb,role=$3 WHERE id=$1', [
    id,
    JSON.stringify(roles),
    roles.includes('Admin') ? 'admin' : 'user',
  ]);
  const refreshed = await json(
    'POST',
    '/v1/auth/login',
    null,
    { client_id: 'aio-local', email, password: 'test-password-123' },
    200,
    identityUrl,
  );
  const header = JSON.parse(Buffer.from(refreshed.data.access_token.split('.')[0], 'base64url'));
  check(header.alg === 'ES256' && header.typ === 'at+jwt', 'Public access token must use ES256');
  check(refreshed.data.expires_in === 900, 'FTISU-compatible public lifetime must be 900 seconds');
  return { id, email, token: refreshed.data.access_token, refresh: refreshed.data.refresh_token };
}

let identityDb;
let projectDb;
const control = new Client({ ...database, database: 'aio_contract_control' });
try {
  await control.connect();
  for (const name of names) {
    check(/^aio_review_[a-z_]+_\d+_[a-f0-9]+$/.test(name), 'Unsafe temporary database name');
    await control.query(`CREATE DATABASE "${name}"`);
    created.push(name);
  }
  await migrate(names[0], identityDir);
  await migrate(names[1], projectDir);

  // Upgrade existing IDs and legacy review state without pretending a download
  // was an actual external submission.
  await migrate(names[2], identityDir, true);
  await migrate(names[3], projectDir, true);
  const oldIdentity = await connection(names[2]);
  const oldProject = await connection(names[3]);
  const ownerId = randomUUID(),
    projectId = randomUUID(),
    conferenceId = randomUUID(),
    groupId = randomUUID(),
    paperId = randomUUID(),
    versionId = randomUUID();
  await oldIdentity.query(
    `INSERT INTO accounts(id,email,password_hash,first_name,last_name,role)
    VALUES($1,'legacy-admin@example.com','keep-existing-hash','Legacy','Admin','admin')`,
    [ownerId],
  );
  await oldProject.query("INSERT INTO projects(id,title) VALUES($1,'Existing project')", [
    projectId,
  ]);
  await oldProject.query(
    `INSERT INTO conferences(id,name,template_id,template_name,invite_code,advisor_id,advisor_email)
    VALUES($1,'Existing conference','article','Article','legacy-invite',$2,'legacy-admin@example.com')`,
    [conferenceId, ownerId],
  );
  await oldProject.query(
    "INSERT INTO conference_groups(id,conference_id,name,invite_code) VALUES($1,$2,'Old group','legacy-group')",
    [groupId, conferenceId],
  );
  await oldProject.query(
    "INSERT INTO papers(id,conference_id,group_id,project_id,title) VALUES($1,$2,$3,$4,'Old paper')",
    [paperId, conferenceId, groupId, projectId],
  );
  await oldProject.query(
    `INSERT INTO paper_versions(id,paper_id,number,file_name,size,submitted_by_id,submitted_by_email)
    VALUES($1,$2,1,'unchanged.pdf',123,$3,'legacy-admin@example.com')`,
    [versionId, paperId, ownerId],
  );
  await oldProject.query(
    "UPDATE papers SET status='completed',approved_version_id=$2 WHERE id=$1",
    [paperId, versionId],
  );
  await oldProject.query(
    `INSERT INTO paper_events(id,paper_id,type,by_id,by_email,by_name,version_number,note)
    VALUES($1,$2,'completed',$3,'legacy-admin@example.com','Legacy Admin',1,'Old download')`,
    [randomUUID(), paperId, ownerId],
  );
  await migrate(names[2], identityDir);
  await migrate(names[3], projectDir);
  const [preserved] = (
    await oldIdentity.query('SELECT id,password_hash,identity_roles FROM accounts WHERE id=$1', [
      ownerId,
    ])
  ).rows;
  check(
    preserved.id === ownerId &&
      preserved.password_hash === 'keep-existing-hash' &&
      preserved.identity_roles.includes('Admin'),
    'Identity upgrade changed existing account',
  );
  const [legacyPaper] = (
    await oldProject.query('SELECT status,approved_version_id FROM papers WHERE id=$1', [paperId])
  ).rows;
  check(
    legacyPaper.status === 'approved' && legacyPaper.approved_version_id === versionId,
    'Legacy approved PDF must be retained without false submission',
  );
  check(
    (await oldProject.query('SELECT count(*)::int AS n FROM paper_external_submissions')).rows[0]
      .n === 0,
    'Upgrade must not invent external submission',
  );
  check(
    (await oldProject.query('SELECT type FROM paper_events WHERE paper_id=$1', [paperId])).rows[0]
      .type === 'legacy_downloaded',
    'Old download history must not claim external submission',
  );

  provider = await fakeFtisu(identityRequire('jsonwebtoken'));
  Object.assign(process.env, {
    NODE_ENV: 'test',
    PORT: '3001',
    DATABASE_HOST: database.host,
    DATABASE_PORT: String(database.port),
    DATABASE_USER: database.user,
    DATABASE_PASSWORD: database.password,
    DATABASE_NAME: names[0],
    DATABASE_SSL: 'false',
    JWT_ACCESS_SECRET: secret,
    JWT_ISSUER: 'isolated-aio-identity',
    JWT_AUDIENCE: 'isolated-aio-api',
    JWT_ACCESS_TTL_SECONDS: '900',
    REFRESH_TOKEN_TTL_DAYS: '30',
    PASSWORD_RESET_TTL_MINUTES: '30',
    FRONTEND_URL: 'http://localhost:5173',
    CORS_ORIGINS: 'http://localhost:5173',
    INTERNAL_API_TOKEN: 'isolated-internal-test-credential',
    FTISU_ENABLED: 'true',
    AUTH_PROVIDER: 'local',
    FTISU_ISSUER: provider.issuer,
    FTISU_CLIENT_ID: provider.clientId,
    FTISU_CLIENT_SECRET: provider.clientSecret,
    FTISU_TOKEN_ENCRYPTION_KEY: 'ab'.repeat(32),
    FTISU_REDIRECT_URI: 'http://localhost:5173/api/auth/ftisu/callback',
    LOCAL_AUTH_CLIENT_ID: 'aio-local',
    RETURN_PASSWORD_RESET_URL: 'false',
    ASSETS_BUCKET: 'isolated-assets',
    S3_ENDPOINT: 'http://127.0.0.1:1',
    S3_ACCESS_KEY: 'isolated',
    S3_SECRET_KEY: 'isolated',
  });
  identityDb = await connection(names[0]);
  projectDb = await connection(names[1]);
  const { Test: IdentityTest } = identityRequire('@nestjs/testing');
  const { ValidationPipe: IdentityPipe, RequestMethod } = identityRequire('@nestjs/common');
  const { AppModule: IdentityApp } = identityRequire(resolve(identityDir, 'dist/app.module.js'));
  const { AuthMailService } = identityRequire(
    resolve(identityDir, 'dist/modules/auth/auth-mail.service.js'),
  );
  const identityModule = await IdentityTest.createTestingModule({ imports: [IdentityApp] })
    .overrideProvider(AuthMailService)
    .useValue({
      configured: () => true,
      sendPasswordReset: async (email, url) => {
        messages.push({ email, url });
      },
    })
    .compile();
  const identity = identityModule.createNestApplication({ logger: false });
  apps.push(identity);
  identity.setGlobalPrefix('api', {
    exclude: [
      'internal/auth/resolve',
      'internal/auth/local/resolve',
      'internal/auth/ftisu/resolve',
    ].map((path) => ({ path, method: RequestMethod.POST })),
  });
  identity.useGlobalPipes(
    new IdentityPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }),
  );
  identity.useGlobalFilters(
    new (identityRequire(
      resolve(identityDir, 'dist/shared/http/global-exception.filter.js'),
    ).GlobalExceptionFilter)(),
  );
  await identity.listen(0, '127.0.0.1');
  identityUrl = await identity.getUrl();

  process.env.DATABASE_NAME = names[1];
  const ProjectTest = IdentityTest;
  const { ValidationPipe } = projectRequire('@nestjs/common');
  const { AppModule: ProjectApp } = projectRequire(resolve(projectDir, 'dist/app.module.js'));
  const { AssetStorage } = projectRequire(
    resolve(projectDir, 'dist/modules/projects/asset-storage.js'),
  );
  const objects = new Map();
  const storage = {
    put: async (id, bytes) => objects.set(id, Buffer.from(bytes)),
    get: async (id) => (objects.has(id) ? Readable.from(objects.get(id)) : null),
    remove: async (ids) => ids.forEach((id) => objects.delete(id)),
    copy: async (pairs) =>
      pairs.forEach(({ from, to }) => {
        if (objects.has(from)) objects.set(to, Buffer.from(objects.get(from)));
      }),
  };
  const projectModule = await ProjectTest.createTestingModule({ imports: [ProjectApp] })
    .overrideProvider(AssetStorage)
    .useValue(storage)
    .compile();
  // The testing module comes from identity's dependencies. Use project's own
  // adapter so its StreamableFile is recognized instead of serialized as JSON.
  const project = projectModule.createNestApplication(
    new (projectRequire('@nestjs/platform-express').ExpressAdapter)(),
    { logger: false },
  );
  apps.push(project);
  project.setGlobalPrefix('api');
  project.useGlobalPipes(
    new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }),
  );
  project.useGlobalFilters(
    new (projectRequire(resolve(projectDir, 'dist/shared/http.js')).GlobalExceptionFilter)(),
  );
  await project.listen(0, '127.0.0.1');
  Object.assign(process.env, {
    IDENTITY_SERVICE_URL: identityUrl,
    PROJECT_SERVICE_URL: await project.getUrl(),
  });
  const GatewayTest = IdentityTest;
  const gatewayModule = await GatewayTest.createTestingModule({
    imports: [gatewayRequire(resolve(gatewayDir, 'dist/app.module.js')).AppModule],
  }).compile();
  const gateway = gatewayModule.createNestApplication({ bodyParser: false, logger: false });
  apps.push(gateway);
  gatewayRequire(resolve(gatewayDir, 'dist/gateway.js')).configureGateway(gateway);
  await gateway.listen(0, '127.0.0.1');
  gatewayUrl = await gateway.getUrl();

  const admin = await register('admin', ['Admin']);
  const student = await register('student', ['Student'], 'A'.repeat(120));
  const peer = await register('peer');
  const teachers = [];
  for (let n = 0; n < 4; n++) teachers.push(await register(`lecturer${n}`, ['Lecturer']));
  const conference = await json(
    'POST',
    '/conferences',
    admin,
    {
      name: 'Conference A',
      reviewerEmails: teachers.slice(0, 3).map((actor) => actor.email),
      memberEmails: [student.email, peer.email],
    },
    201,
  );
  await json(
    'POST',
    '/conferences',
    teachers[0],
    { name: 'Forbidden lecturer-created conference' },
    403,
  );
  const group = await json(
    'POST',
    `/conferences/${conference.id}/groups`,
    admin,
    { name: 'Group A' },
    201,
  );
  await json('POST', `/conferences/${conference.id}/groups/${group.id}/members`, admin, {
    emails: [student.email, peer.email],
  });
  await json(
    'PATCH',
    `/conferences/${conference.id}`,
    teachers[0],
    { name: 'Forbidden settings' },
    403,
  );
  const source = await json('POST', '/projects', student, { name: 'Source A' }, 201);
  const sourceId = source.projectId;
  await json('GET', `/projects/${sourceId}`, teachers[0], undefined, 403);
  await json('GET', `/projects/${sourceId}`, admin, undefined, 403);
  const paper = await json(
    'POST',
    `/conferences/${conference.id}/papers`,
    student,
    { projectId: sourceId, title: 'Paper A' },
    201,
  );
  const anotherSource = await json('POST', '/projects', peer, { name: 'Second source, same group' }, 201);
  const duplicate = await json('POST', `/conferences/${conference.id}/papers`, peer,
    { projectId: anotherSource.projectId, title: 'Forbidden second paper' }, 409);
  check((duplicate.error?.code ?? duplicate.code) === 'GROUP_ALREADY_HAS_PAPER', 'A groupmate must not add a second paper');

  const raceConference = await json('POST', '/conferences', admin,
    { name: 'Concurrent first paper', reviewerEmails: [teachers[0].email], memberEmails: [student.email, peer.email] }, 201);
  const raceGroup = await json('POST', `/conferences/${raceConference.id}/groups`, admin, { name: 'Concurrent group' }, 201);
  await json('POST', `/conferences/${raceConference.id}/groups/${raceGroup.id}/members`, admin, { emails: [student.email, peer.email] });
  const raceSources = await Promise.all([
    json('POST', '/projects', student, { name: 'Race source one' }, 201),
    json('POST', '/projects', peer, { name: 'Race source two' }, 201),
  ]);
  const attempts = await Promise.all([student, peer].map(async (actor, index) => {
    const response = await fetch(`${gatewayUrl}/api/conferences/${raceConference.id}/papers`, {
      method: 'POST', headers: { authorization: `Bearer ${actor.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ projectId: raceSources[index].projectId, title: `Concurrent paper ${index}` }),
    });
    return { status: response.status, body: await response.json() };
  }));
  assert.deepEqual(attempts.map(attempt => attempt.status).sort(), [201, 409]);
  const rejected = attempts.find(attempt => attempt.status === 409).body;
  check((rejected.error?.code ?? rejected.code) === 'GROUP_ALREADY_HAS_PAPER', 'Concurrent creation must return a group conflict');
  check((await json('GET', `/conferences/${raceConference.id}`, student)).papers.length === 1, 'Concurrent requests must persist exactly one paper');
  console.log('PASS one paper per group, including simultaneous requests from two groupmates');
  await json('POST', `/papers/${paper.id}/versions`, peer, pdfForm('forbidden-peer'), 403);
  let current = await json('POST', `/papers/${paper.id}/versions`, student, pdfForm('v1'), 201);
  const v1 = current.versions.at(-1).id;
  current = await json('POST', `/papers/${paper.id}/review`, teachers[0], {
    versionId: v1,
    decision: 'approved',
  });
  check(
    current.status === 'submitted' && !current.approvedVersionId,
    'One of three must not approve the paper',
  );
  const rootForm = new FormData();
  const selection = {
    quote: 'Selected paragraph',
    rects: [{ page: 1, x: 0.2, y: 0.3, width: 0.4, height: 0.02 }],
  };
  for (const [key, value] of Object.entries({
    versionId: v1,
    page: '1',
    x: '0.2',
    y: '0.3',
    text: 'Review question',
    selection: JSON.stringify(selection),
  }))
    rootForm.append(key, value);
  for (const actor of [student, peer, admin, teachers[3]]) {
    await json('POST', `/papers/${paper.id}/comments`, actor, rootForm, 403);
  }
  const comment = await json('POST', `/papers/${paper.id}/comments`, teachers[0], rootForm, 201);
  assert.deepEqual(
    comment.selection,
    selection,
    'Text selection must persist with the PDF version',
  );
  const reloaded = (await json('GET', `/papers/${paper.id}`, teachers[0])).paper;
  check(
    reloaded.comments.find((item) => item.id === comment.id)?.selection?.quote === selection.quote,
    'Reload must retain the quoted paragraph and highlight geometry',
  );
  const invalidSelection = new FormData();
  for (const [key, value] of rootForm.entries()) invalidSelection.append(key, value);
  invalidSelection.set(
    'selection',
    JSON.stringify({
      ...selection,
      rects: [{ page: 1, x: 0.9, y: 0.3, width: 0.4, height: 0.02 }],
    }),
  );
  await json('POST', `/papers/${paper.id}/comments`, teachers[0], invalidSelection, 400);
  const replyForm = new FormData();
  for (const [key, value] of Object.entries({
    versionId: v1,
    parentId: comment.id,
    page: '1',
    x: '0.8',
    y: '0.8',
    text: 'Student reply without new PDF',
  }))
    replyForm.append(key, value);
  const reply = await json('POST', `/papers/${paper.id}/comments`, student, replyForm, 201);
  check(
    reply.parentId === comment.id &&
      reply.x === comment.x &&
      reply.authorRole === 'student' &&
      reply.selection === null,
    'Reply must keep its parent PDF pin',
  );
  const forgedReply = new FormData();
  for (const [key, value] of replyForm.entries()) forgedReply.append(key, value);
  forgedReply.set('parentId', randomUUID());
  await json('POST', `/papers/${paper.id}/comments`, student, forgedReply, 404);
  console.log('PASS only assigned lecturers create annotations; students can reply to real comments');
  const generalForm = new FormData();
  generalForm.set('scope', 'paper');
  generalForm.set('versionId', v1);
  generalForm.set('text', 'Please fix the overall layout and line spacing.');
  for (const actor of [student, peer, admin, teachers[3]])
    await json('POST', `/papers/${paper.id}/comments`, actor, generalForm, 403);
  const beforeGeneral = (await json('GET', `/papers/${paper.id}`, student)).paper;
  const general = await json('POST', `/papers/${paper.id}/comments`, teachers[0], generalForm, 201);
  assert.deepEqual([general.page, general.x, general.y, general.selection], [null, null, null, null]);
  const generalReplyForm = new FormData();
  for (const [key, value] of Object.entries({ versionId: v1, parentId: general.id, text: 'Layout updated', page: '1', x: '0.9', y: '0.9' })) generalReplyForm.set(key, value);
  const generalReply = await json('POST', `/papers/${paper.id}/comments`, peer, generalReplyForm, 201);
  assert.deepEqual([generalReply.parentId, generalReply.page, generalReply.x, generalReply.y], [general.id, null, null, null]);
  generalReplyForm.delete('page'); generalReplyForm.delete('x'); generalReplyForm.delete('y');
  generalReplyForm.set('text', 'Thanks for the update.');
  const lecturerReply = await json('POST', `/papers/${paper.id}/comments`, teachers[1], generalReplyForm, 201);
  check(lecturerReply.parentId === general.id && lecturerReply.page === null, 'Lecturer replies must retain the general thread');
  const afterGeneral = (await json('GET', `/papers/${paper.id}`, student)).paper;
  assert.equal(afterGeneral.status, beforeGeneral.status);
  assert.deepEqual(afterGeneral.reviews, beforeGeneral.reviews);
  check(afterGeneral.comments.find(item => item.id === general.id)?.page === null, 'Reload must retain whole-paper feedback without a PDF pin');
  const invalidGeneral = new FormData();
  for (const [key, value] of generalForm.entries()) invalidGeneral.set(key, value);
  invalidGeneral.set('selection', JSON.stringify(selection));
  await json('POST', `/papers/${paper.id}/comments`, teachers[0], invalidGeneral, 400);
  invalidGeneral.delete('selection');invalidGeneral.set('scope', 'unknown');
  await json('POST', `/papers/${paper.id}/comments`, teachers[0], invalidGeneral, 400);
  invalidGeneral.delete('scope');
  await json('POST', `/papers/${paper.id}/comments`, teachers[0], invalidGeneral, 400);
  console.log('PASS whole-paper feedback, student/lecturer replies, null anchors, permissions and independent review decisions');
  current = await json(
    'POST',
    `/papers/${paper.id}/versions`,
    student,
    pdfForm('v2-during-review'),
    201,
  );
  const v2 = current.versions.at(-1).id;
  check(
    current.status === 'submitted' && current.reviews.some((vote) => vote.versionId === v1),
    'New PDF must preserve old votes without inheriting approval',
  );
  await json(
    'POST',
    `/papers/${paper.id}/review`,
    teachers[1],
    { versionId: v1, decision: 'approved' },
    409,
  );
  for (const teacher of teachers.slice(0, 3))
    current = await json('POST', `/papers/${paper.id}/review`, teacher, {
      versionId: v2,
      decision: 'approved',
    });
  check(
    current.status === 'approved' && current.approvedVersionId === v2,
    'All three must approve the same PDF',
  );
  const approvedGeneralForm = new FormData();
  for (const [key, value] of Object.entries({ scope: 'paper', versionId: v2, text: 'The overall layout is now correct.' })) approvedGeneralForm.set(key, value);
  await json('POST', `/papers/${paper.id}/comments`, teachers[0], approvedGeneralForm, 201);
  const stillApproved = (await json('GET', `/papers/${paper.id}`, student)).paper;
  assert.equal(stillApproved.status, 'approved');assert.equal(stillApproved.approvedVersionId, v2);
  assert.deepEqual(stillApproved.reviews, current.reviews);
  assert.equal(stillApproved.comments.find(item => item.id === general.id)?.versionId, v1);
  console.log('PASS general feedback does not revoke approvals or copy comments to another PDF version');
  const updatedAssignments = await json('PUT', `/conferences/${conference.id}/reviewers`, admin, {
    emails: teachers.map((actor) => actor.email),
  });
  check(
    updatedAssignments.reviewers.length === 4 &&
      updatedAssignments.reviewers.some((reviewer) => reviewer.email === teachers[3].email),
    'New reviewer was not stored',
  );
  const fourthProfile = await json('GET', '/users/profile', teachers[3]);
  check(
    fourthProfile.data.academicRole === 'advisor',
    'Fourth lecturer lost the authoritative identity role',
  );
  current = (await json('GET', `/papers/${paper.id}`, teachers[3])).paper;
  check(current.status === 'submitted', 'Adding reviewer must recompute unanimity');
  current = await json('POST', `/papers/${paper.id}/review`, teachers[3], {
    versionId: v2,
    decision: 'approved',
  });
  check(
    current.status === 'approved',
    'Existing three approvals must be retained for the fourth reviewer',
  );
  current = await json('POST', `/papers/${paper.id}/review`, teachers[3], {
    versionId: v2,
    decision: 'changes_requested',
  });
  check(current.status === 'changes_requested', 'A current reviewer request must count');
  await json('PUT', `/conferences/${conference.id}/reviewers`, admin, {
    emails: teachers.slice(0, 3).map((actor) => actor.email),
  });
  const download = await fetch(`${gatewayUrl}/api/papers/${paper.id}/versions/${v2}/pdf`, {
    headers: { authorization: `Bearer ${teachers[0].token}` },
  });
  check(download.ok, 'Approved PDF must be downloadable');
  check(
    download.headers.get('content-type')?.startsWith('application/pdf'),
    'PDF download must retain its binary content type',
  );
  const downloadedBytes = Buffer.from(await download.arrayBuffer());
  check(
    downloadedBytes.subarray(0, 5).toString() === '%PDF-' &&
      downloadedBytes.includes(Buffer.from('%%EOF')),
    'Download must contain actual PDF bytes, not a serialized StreamableFile',
  );
  current = (await json('GET', `/papers/${paper.id}`, teachers[0])).paper;
  check(
    current.reviews.some(
      (vote) =>
        vote.reviewer.id === teachers[3].id &&
        !vote.currentlyAssigned &&
        vote.decision === 'changes_requested',
    ),
    'Removed reviewer history must remain without counting in unanimity',
  );
  check(
    current.status === 'approved' && !current.externalSubmissions.length,
    'Downloading must not mark submitted',
  );
  await json('POST', `/papers/${paper.id}/external-submissions`, student, { versionId: v2 }, 403);
  current = await json('POST', `/papers/${paper.id}/external-submissions`, teachers[0], {
    versionId: v2,
  });
  check(
    current.status === 'completed' && current.externalSubmissions.length === 1,
    'Lecturer must explicitly confirm submission',
  );
  current = await json('POST', `/papers/${paper.id}/external-submissions`, teachers[0], {
    versionId: v2,
  });
  check(current.externalSubmissions.length === 1, 'Confirmation must be idempotent');
  current = await json(
    'POST',
    `/papers/${paper.id}/versions`,
    student,
    pdfForm('v3-after-submission'),
    201,
  );
  const v3 = current.versions.at(-1).id;
  check(
    current.status === 'submitted' &&
      !current.approvedVersionId &&
      current.externalSubmissions[0].versionId === v2,
    'New PDF must keep old submission history but require its own review',
  );
  await Promise.all(
    teachers.slice(0, 2).map((teacher) =>
      json('POST', `/papers/${paper.id}/review`, teacher, {
        versionId: v3,
        decision: 'approved',
      }),
    ),
  );
  current = (await json('GET', `/papers/${paper.id}`, teachers[0])).paper;
  check(
    current.reviews.filter((vote) => vote.versionId === v3 && vote.decision === 'approved')
      .length === 2,
    'Concurrent lecturers must not lose each other votes',
  );
  await json(
    'POST',
    `/papers/${paper.id}/external-submissions`,
    teachers[0],
    { versionId: v2 },
    409,
  );
  const parallel = await Promise.all([
    json('POST', `/papers/${paper.id}/versions`, student, pdfForm('v4-race'), 201),
    fetch(`${gatewayUrl}/api/papers/${paper.id}/review`, {
      method: 'POST',
      headers: { authorization: `Bearer ${teachers[0].token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ versionId: v3, decision: 'approved' }),
    }),
  ]);
  check(
    [200, 409].includes(parallel[1].status),
    'Concurrent stale vote must be accepted before upload or rejected after it',
  );
  current = (await json('GET', `/papers/${paper.id}`, teachers[0])).paper;
  check(
    current.status === 'submitted' && !current.approvedVersionId,
    'Concurrent upload must never approve the unseen PDF',
  );
  const conferenceB = await json(
    'POST',
    '/conferences',
    admin,
    { name: 'Conference B', reviewerEmails: [teachers[0].email], memberEmails: [student.email] },
    201,
  );
  const groupB = await json(
    'POST',
    `/conferences/${conferenceB.id}/groups`,
    admin,
    { name: 'Group B' },
    201,
  );
  await json('POST', `/conferences/${conferenceB.id}/groups/${groupB.id}/members`, admin, {
    emails: [student.email],
  });
  await json(
    'POST',
    `/conferences/${conferenceB.id}/papers`,
    student,
    { projectId: sourceId, title: 'Same project forbidden' },
    409,
  );
  const copied = await json('POST', `/projects/${sourceId}/clone`, student, undefined, 201);
  const paperB = await json(
    'POST',
    `/conferences/${conferenceB.id}/papers`,
    student,
    { projectId: copied.projectId, title: 'Independent paper B' },
    201,
  );
  check(
    paperB.status === 'draft' &&
      !paperB.versions.length &&
      !paperB.comments.length &&
      !paperB.reviews.length &&
      !paperB.externalSubmissions.length,
    'Copied content must not inherit review or submission',
  );

  // Browser sessions use an opaque HttpOnly cookie, not provider tokens in storage.
  const browserLogin = await fetch(`${identityUrl}/api/v1/auth/login`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin: 'http://localhost:5173',
      'x-aio-remember': 'true',
    },
    body: JSON.stringify({
      client_id: 'aio-local',
      email: peer.email,
      password: 'test-password-123',
    }),
  });
  check(browserLogin.status === 200, 'Browser login failed');
  const cookieHeader = browserLogin.headers
    .getSetCookie()
    .find((cookie) => cookie.startsWith('aio_session='));
  check(
    cookieHeader?.includes('HttpOnly') && cookieHeader.includes('SameSite=Lax'),
    'Local browser cookie must be HttpOnly/SameSite',
  );
  const browser = { cookie: cookieHeader.split(';')[0] };
  await json('GET', '/users/profile', browser);
  await json('POST', '/auth/local/logout', browser, {});
  await json('GET', '/users/profile', browser, undefined, 401);

  // Single-use refresh rotation, family revocation, and recovery delivery.
  const rotated = await json('POST', '/v1/auth/refresh', null, {
    client_id: 'aio-local',
    refresh_token: student.refresh,
  });
  check(rotated.data.refresh_token !== student.refresh, 'Refresh token must rotate');
  await json(
    'POST',
    '/v1/auth/refresh',
    null,
    { client_id: 'aio-local', refresh_token: student.refresh },
    400,
  );
  await json('GET', '/users/profile', { token: rotated.data.access_token }, undefined, 401);
  await json('POST', '/v1/auth/forgot-password', null, { email: peer.email }, 200, identityUrl);
  check(
    messages.length === 1 && messages[0].email === peer.email,
    'Local recovery must be delivered to email, not leaked in API',
  );
  const resetToken = new URL(messages[0].url).pathname.split('/').at(-1);
  await json(
    'POST',
    '/v1/auth/reset-password',
    null,
    {
      token: resetToken,
      new_password: 'new-test-password-123',
      confirm_password: 'new-test-password-123',
    },
    200,
    identityUrl,
  );
  await json('GET', '/users/profile', peer, undefined, 401);
  await json(
    'POST',
    '/v1/auth/reset-password',
    null,
    {
      token: resetToken,
      new_password: 'new-test-password-123',
      confirm_password: 'new-test-password-123',
    },
    400,
    identityUrl,
  );
  const loginBrowser = async (actor) => {
    const response = await fetch(`${identityUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'http://localhost:5173' },
      body: JSON.stringify({
        client_id: 'aio-local',
        email: actor.email,
        password: 'test-password-123',
      }),
    });
    check(response.ok, 'Link requires a fresh local login');
    const data = (await response.json()).data;
    return {
      cookie: response.headers
        .getSetCookie()
        .find((cookie) => cookie.startsWith('aio_session='))
        .split(';')[0],
      token: data.access_token,
      refresh: data.refresh_token,
    };
  };
  const linkBrowser = async (browser, user, expectedError, beforeCallback) => {
    const started = await fetch(`${gatewayUrl}/api/auth/ftisu/link/start`, {
      method: 'POST',
      headers: {
        cookie: browser.cookie,
        origin: 'http://localhost:5173',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ next: '/profile' }),
    });
    check(started.ok, 'Could not start explicit FTISU link');
    const transactionCookie = started.headers
      .getSetCookie()
      .find((cookie) => cookie.startsWith('ftisu_oauth='))
      .split(';')[0];
    const query = provider.authorize((await started.json()).data.authorizationUrl, user);
    if (beforeCallback) await beforeCallback();
    const callback = await fetch(`${gatewayUrl}/api/auth/ftisu/callback?${query}`, {
      headers: { cookie: transactionCookie },
      redirect: 'manual',
    });
    check(callback.status === 303, 'OIDC callback must redirect without exposing tokens');
    const location = new URL(callback.headers.get('location'));
    if (expectedError) {
      check(
        location.searchParams.get('ftisu_error') === expectedError,
        'Expected secure link rejection',
      );
      return null;
    }
    check(location.pathname === '/auth/ftisu/complete', 'OIDC link callback failed');
    check(
      callback.headers.getSetCookie().some((cookie) => cookie.startsWith('aio_session=;')),
      'Successful link must clear local cookie',
    );
    return {
      cookie: callback.headers
        .getSetCookie()
        .find((cookie) => cookie.startsWith('ftisu_session='))
        .split(';')[0],
    };
  };
  const localStudent = await loginBrowser(student);
  const ftisuUser = {
    sub: 'ftisu:stable-subject-not-a-uuid',
    name: 'Student FTISU',
    email: student.email,
    email_verified: true,
    roles: ['Student'],
  };
  const ordinaryStart = await fetch(`${gatewayUrl}/api/auth/ftisu/start`, { redirect: 'manual' });
  const ordinaryQuery = provider.authorize(ordinaryStart.headers.get('location'), ftisuUser);
  const collision = await fetch(`${gatewayUrl}/api/auth/ftisu/callback?${ordinaryQuery}`, {
    headers: {
      cookie: ordinaryStart.headers
        .getSetCookie()
        .find((cookie) => cookie.startsWith('ftisu_oauth='))
        .split(';')[0],
    },
    redirect: 'manual',
  });
  check(
    new URL(collision.headers.get('location')).searchParams.get('ftisu_error') ===
      'FTISU_ACCOUNT_LINK_REQUIRED',
    'Email collision must not automatically merge identities',
  );
  const staleBrowser = await loginBrowser(teachers[3]);
  await linkBrowser(
    staleBrowser,
    { ...ftisuUser, email: teachers[3].email, roles: ['Lecturer'] },
    'FTISU_SESSION_INVALID',
    () => json('POST', '/auth/local/logout', staleBrowser, {}),
  );
  await linkBrowser(
    localStudent,
    { ...ftisuUser, email: 'different@example.com' },
    'FTISU_LINK_EMAIL_MISMATCH',
  );
  await json('GET', `/projects/${sourceId}`, { cookie: localStudent.cookie });
  const linked = await linkBrowser(localStudent, ftisuUser);
  const otherBrowser = await loginBrowser(teachers[3]);
  await linkBrowser(
    otherBrowser,
    { ...ftisuUser, email: teachers[3].email, roles: ['Lecturer'] },
    'FTISU_ACCOUNT_LINK_REQUIRED',
  );
  await json('GET', '/users/profile', { cookie: otherBrowser.cookie });
  const linkedProfile = await json('GET', '/users/profile', linked);
  check(
    linkedProfile.data.id === student.id && linkedProfile.data.authProvider === 'ftisu',
    'FTISU link must preserve AIO UUID',
  );
  const upstreamProfile = await json('GET', '/auth/ftisu/me', linked);
  check(
    upstreamProfile.data.id === ftisuUser.sub,
    'FTISU subject must remain opaque, separate from AIO UUID',
  );
  await json('GET', `/projects/${sourceId}`, linked);
  await json('GET', `/projects/${copied.projectId}`, linked);
  const { seal, unseal } = identityRequire(
    resolve(identityDir, 'dist/modules/ftisu/ftisu.crypto.js'),
  );
  const [ftisuStored] = (
    await identityDb.query(
      'SELECT id,encrypted_tokens FROM ftisu_sessions WHERE account_id=$1 AND revoked_at IS NULL',
      [student.id],
    )
  ).rows;
  const expiring = unseal(ftisuStored.encrypted_tokens, 'ab'.repeat(32));
  expiring.expires = Date.now() - 1000;
  expiring.refreshed = 0;
  await identityDb.query('UPDATE ftisu_sessions SET encrypted_tokens=$2 WHERE id=$1', [
    ftisuStored.id,
    seal(expiring, 'ab'.repeat(32)),
  ]);
  const beforeRefresh = provider.refreshes;
  await Promise.all([
    json('POST', '/auth/ftisu/refresh', linked, {}),
    json('POST', '/auth/ftisu/refresh', linked, {}),
  ]);
  check(
    provider.refreshes === beforeRefresh + 1,
    'Concurrent FTISU refresh must rotate exactly once without reusing the consumed token',
  );
  await json('GET', `/projects/${sourceId}`, linked);
  await json('GET', '/users/profile', { cookie: localStudent.cookie }, undefined, 401);
  await json('GET', '/users/profile', { token: localStudent.token }, undefined, 401);
  await json(
    'POST',
    '/v1/auth/refresh',
    null,
    { client_id: 'aio-local', refresh_token: localStudent.refresh },
    400,
    identityUrl,
  );
  await json(
    'POST',
    '/v1/auth/login',
    null,
    { client_id: 'aio-local', email: student.email, password: 'test-password-123' },
    401,
    identityUrl,
  );
  const config = identityModule.get(identityRequire('@nestjs/config').ConfigService);
  config.set('auth.provider', 'ftisu');
  await json('GET', '/users/profile', admin, undefined, 401);
  await json(
    'POST',
    '/v1/auth/login',
    null,
    { client_id: 'aio-local', email: admin.email, password: 'test-password-123' },
    403,
    identityUrl,
  );
  check(
    (await json('GET', '/auth/config', null)).provider === 'ftisu',
    'Primary-provider switch must reach FE',
  );
  await json('GET', `/projects/${sourceId}`, linked);
  const beforeLogout = provider.revocations;
  await json('POST', '/auth/ftisu/logout', linked, {});
  check(
    provider.revocations === beforeLogout + 1,
    'FTISU logout must revoke upstream refresh token',
  );
  await json('GET', '/users/profile', linked, undefined, 401);
  console.log(
    JSON.stringify({
      freshMigrations: true,
      upgradePreservesIds: true,
      publicES256: true,
      adminManagement: true,
      threeReviewerUnanimity: true,
      currentAssignments: true,
      versionIsolation: true,
      staleAndConcurrentReview: true,
      studentReplies: true,
      manualExternalSubmission: true,
      independentConferenceCopy: true,
      httpOnlyLocalSession: true,
      refreshReuseRevokesFamily: true,
      passwordRecovery: true,
      ftisuPkceES256: true,
      concurrentFtisuRefresh: true,
      explicitLinkPreservesProjects: true,
      linkEmailMismatchRejected: true,
      noEmailAutoMerge: true,
      staleLocalLinkProofRejected: true,
      boundSubjectTakeoverRejected: true,
      primaryFtisuSwitch: true,
    }),
  );
} finally {
  for (const app of apps.reverse()) await app.close().catch(() => undefined);
  if (provider) await provider.close();
  for (const pool of pools) await pool.end().catch(() => undefined);
  for (const name of created.reverse()) {
    if (!names.includes(name) || !/^aio_review_[a-z_]+_\d+_[a-f0-9]+$/.test(name))
      throw new Error('Refusing unsafe database cleanup');
    await control.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`).catch(() => undefined);
  }
  await control.end();
}
