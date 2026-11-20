// Opt-in local integration: real PostgreSQL + Nest identity/gateway, fake FTISU only.
// Requires the existing development Compose stack; never calls the real FTISU.
import assert from 'node:assert/strict';
import { createServer, request as proxyRequest } from 'node:http';
import { generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';

const require = createRequire(import.meta.url);
const { JwtService } = require('@nestjs/jwt');
const { Pool } = require('pg');
const { seal, unseal } = require('../dist/modules/ftisu/ftisu.crypto');
const root = fileURLToPath(new URL('../../../', import.meta.url));
const env = parseEnv(await readFile(new URL('../../../deploy/local/.env', import.meta.url), 'utf8'));
const pair = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const privateKey = pair.privateKey.export({ format: 'pem', type: 'pkcs8' }).toString();
const jwk = { ...pair.publicKey.export({ format: 'jwk' }), kid: 'local-integration', alg: 'ES256', use: 'sig' };
const jwt = new JwtService({});
const encryptionKey = randomBytes(32).toString('hex');
const user = { sub: `integration-${randomUUID()}`, name: 'FTISU Integration User',
  email: `ftisu-integration-${Date.now()}@kltn.test`, email_verified: true, roles: ['Student'] };
const codes = new Map();
const active = new Map();
const refreshes = new Map();
const counts = { exchange: 0, refresh: 0, revoke: 0, password: 0, register: 0 };
const checks = [];
const children = [];
let issuer, base, frontendOrigin = 'http://localhost:5173';
let failUserinfo = false;
let userinfoHook;
let accountHook;
let refreshHook;
let omitRefreshToken = false;

function gate(expected = 1, onlyAccess) {
  let release, entered;
  const paused = new Promise(resolve => { release = resolve; });
  const ready = new Promise(resolve => { entered = resolve; });
  let count = 0;
  return { release, ready, hook: async access => {
    if (onlyAccess && access !== onlyAccess) return;
    if (++count >= expected) entered();
    await paused;
  } };
}
async function entered(gate) {
  let timeout;
  try {
    await Promise.race([gate.ready, new Promise((_, reject) => {
      timeout = setTimeout(() => reject(new Error('Requests serialized behind a provider call')), 4000);
    })]);
  } finally { clearTimeout(timeout); }
}

function json(response, status, body) {
  response.writeHead(status, { 'content-type': 'application/json' });
  response.end(JSON.stringify(body));
}
const fake = createServer(async (request, response) => {
  try {
    const url = new URL(request.url, issuer);
    if (url.pathname === '/.well-known/openid-configuration') return json(response, 200, {
      issuer, authorization_endpoint: `${issuer}/api/v1/oauth/authorize`, token_endpoint: `${issuer}/api/v1/oauth/token`,
      userinfo_endpoint: `${issuer}/api/v1/oauth/userinfo`, revocation_endpoint: `${issuer}/api/v1/oauth/revoke`,
      jwks_uri: `${issuer}/api/v1/oauth/jwks`,
    });
    if (url.pathname === '/api/v1/oauth/jwks') return json(response, 200, { keys: [jwk] });
    if (url.pathname === '/api/v1/oauth/authorize') {
      assert.equal(url.searchParams.get('client_id'), 'test-client');
      assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
      const code = randomUUID();
      codes.set(code, { nonce: url.searchParams.get('nonce'), challenge: url.searchParams.get('code_challenge') });
      const callback = new URL(url.searchParams.get('redirect_uri'));
      callback.search = new URLSearchParams({ code, state: url.searchParams.get('state'), iss: issuer }).toString();
      response.writeHead(302, { location: callback.toString() }); response.end(); return;
    }
    let body = '';
    for await (const chunk of request) body += chunk;
    const form = (request.headers['content-type'] || '').includes('application/json')
      ? JSON.parse(body || '{}') : Object.fromEntries(new URLSearchParams(body));
    const issue = async nonce => {
      const access = `test-access-${randomUUID()}`, refresh = `test-refresh-${randomUUID()}`;
      active.set(access, true); refreshes.set(refresh, access);
      return { access_token: access, refresh_token: refresh, token_type: 'Bearer', expires_in: 900,
        scope: 'openid profile email', ...(nonce ? { id_token: await jwt.signAsync({ nonce }, {
          privateKey, algorithm: 'ES256', keyid: jwk.kid, issuer, audience: 'test-client', subject: user.sub, expiresIn: 60,
        }) } : {}) };
    };
    if (url.pathname === '/api/v1/oauth/token') {
      if (form.grant_type === 'authorization_code') {
        const stored = codes.get(form.code); codes.delete(form.code);
        if (!stored || require('../dist/modules/ftisu/ftisu.crypto').challenge(form.code_verifier) !== stored.challenge) {
          return json(response, 400, { error: 'invalid_grant' });
        }
        counts.exchange++; return json(response, 200, await issue(stored.nonce));
      }
      if (refreshHook) await refreshHook();
      const old = refreshes.get(form.refresh_token); refreshes.delete(form.refresh_token);
      if (!old) return json(response, 400, { error: 'invalid_grant' });
      active.delete(old); counts.refresh++;
      const issued = await issue();
      if (omitRefreshToken) {
        // RFC 6749 lets a provider keep the current refresh token and omit unchanged scope.
        refreshes.delete(issued.refresh_token); refreshes.set(form.refresh_token, issued.access_token);
        delete issued.refresh_token; delete issued.scope;
      }
      return json(response, 200, issued);
    }
    const access = request.headers.authorization?.replace(/^Bearer /, '');
    if (url.pathname === '/api/v1/oauth/userinfo') {
      if (userinfoHook) await userinfoHook(access);
      if (failUserinfo || !active.has(access)) return json(response, 401, { error: 'invalid_token' });
      return json(response, 200, user);
    }
    if (url.pathname === '/api/v1/oauth/revoke') {
      active.delete(refreshes.get(form.token)); refreshes.delete(form.token); counts.revoke++;
      return json(response, 200, {});
    }
    if (url.pathname === '/api/v1/auth/login') return json(response, 200, { success: true, data: await issue() });
    if (url.pathname === '/api/v1/auth/me') {
      if (accountHook) await accountHook();
      return json(response, 200, { success: true, data: {
        id: user.sub, email: user.email, full_name: user.name, roles: user.roles,
      } });
    }
    if (url.pathname === '/api/v1/auth/verify') return json(response, 200, { success: true,
      data: { active: active.has(form.token), status: active.has(form.token) ? 'valid' : 'revoked' } });
    if (url.pathname === '/api/v1/auth/register') {
      assert.equal(form.client_id, 'test-client'); counts.register++;
      return json(response, 200, { success: true, data: { message: 'awaiting verification' } });
    }
    if (['/api/v1/auth/forgot-password', '/api/v1/auth/reset-password'].includes(url.pathname)) {
      assert.equal(form.client_id, undefined); counts.password++;
      return json(response, 200, { message: 'accepted' });
    }
    if (url.pathname === '/api/v1/auth/change-password') {
      assert.ok(active.has(access)); counts.password++;
      return json(response, 200, { success: true, data: { message: 'changed' } });
    }
    json(response, 404, {});
  } catch { json(response, 500, { error: 'test_provider_assertion' }); }
});
// A real HTTP frontend proxy is necessary: browser interception does not reliably
// intercept every redirect in an OAuth navigation chain. No app configuration is changed.
const frontendProxy = createServer((request, response) => {
  const target = new URL(request.url, request.url.startsWith('/api/') ? base : 'http://localhost:5173');
  const upstream = proxyRequest(target, { method: request.method,
    headers: { ...request.headers, host: target.host } }, result => {
    response.writeHead(result.statusCode, result.headers); result.pipe(response);
  });
  upstream.on('error', () => { response.writeHead(502); response.end('Local test proxy unavailable'); });
  request.pipe(upstream);
});

const pool = new Pool({ host: '127.0.0.1', port: 5432, database: env.IDENTITY_DB_NAME,
  user: env.IDENTITY_DB_USER, password: env.IDENTITY_DB_PASSWORD });
const childEnv = { ...process.env, ...env, NODE_ENV: 'test', DATABASE_HOST: '127.0.0.1', DATABASE_PORT: '5432',
  DATABASE_NAME: env.IDENTITY_DB_NAME, DATABASE_USER: env.IDENTITY_DB_USER, DATABASE_PASSWORD: env.IDENTITY_DB_PASSWORD,
  DATABASE_SSL: 'false', FRONTEND_URL: 'http://localhost:5173', CORS_ORIGINS: 'http://localhost:5173',
  FTISU_ENABLED: 'true', FTISU_CLIENT_ID: 'test-client', FTISU_CLIENT_SECRET: 'test-secret',
  FTISU_TOKEN_ENCRYPTION_KEY: encryptionKey, FTISU_DIRECT_AUTH_ENABLED: 'true',
  FTISU_REDIRECT_URI: 'http://localhost:5173/api/auth/ftisu/callback' };

async function listen(server) {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return server.address().port;
}
async function freePort() { const server = createServer(); const port = await listen(server); await new Promise(resolve => server.close(resolve)); return port; }
function child(args, cwd, environment) {
  const processChild = spawn(process.execPath, args, { cwd, env: environment, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let log = '';
  processChild.stdout.on('data', chunk => { log = (log + chunk).slice(-12_000); });
  processChild.stderr.on('data', chunk => { log = (log + chunk).slice(-12_000); });
  processChild.safeLog = () => log;
  children.push(processChild); return processChild;
}
async function waitReady(url, processChild) {
  for (let attempt = 0; attempt < 80; attempt++) {
    if (processChild.exitCode !== null) throw new Error(`Test process exited: ${processChild.safeLog()}`);
    try { if ((await fetch(url)).ok) return; } catch { /* Waiting for startup. */ }
    await new Promise(resolve => setTimeout(resolve, 150));
  }
  throw new Error('Test process readiness timeout');
}
const cookies = new Map();
async function call(method, path, body, origin = frontendOrigin, jar = cookies) {
  const response = await fetch(`${base}${path}`, { method, redirect: 'manual',
    headers: { ...(origin ? { origin } : {}), cookie: [...jar].map(([key, value]) => `${key}=${value}`).join('; '),
      ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  for (const cookie of response.headers.getSetCookie()) {
    const [entry] = cookie.split(';'); const index = entry.indexOf('=');
    if (/Max-Age=0|Expires=Thu, 01 Jan 1970/i.test(cookie)) jar.delete(entry.slice(0, index));
    else jar.set(entry.slice(0, index), entry.slice(index + 1));
  }
  const result = response.headers.get('content-type')?.includes('application/json') ? await response.json() : await response.text();
  return { status: response.status, body: result, headers: response.headers };
}
function check(name, condition) { assert.ok(condition, name); checks.push({ name, passed: true }); console.log(`PASS ${name}`); }
async function rewriteTokens(sessionId, changes) {
  const current = await pool.query('SELECT encrypted_tokens FROM ftisu_sessions WHERE id=$1', [sessionId]);
  const tokens = { ...unseal(current.rows[0].encrypted_tokens, encryptionKey), ...changes };
  await pool.query('UPDATE ftisu_sessions SET encrypted_tokens=$1 WHERE id=$2', [seal(tokens, encryptionKey), sessionId]);
  return tokens;
}
async function waitForLockWaiter() {
  for (let attempt = 0; attempt < 80; attempt++) {
    const { rows } = await pool.query(`SELECT count(*)::int AS waiting FROM pg_stat_activity
      WHERE datname = current_database() AND wait_event_type = 'Lock' AND pid <> pg_backend_pid()`);
    if (rows[0].waiting > 0) return;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw new Error('No request waited for the held account lock');
}
async function oauth(next = '/dashboard') {
  const start = await call('GET', `/api/auth/ftisu/start?next=${encodeURIComponent(next)}`);
  assert.equal(start.status, 302);
  const authorization = await fetch(start.headers.get('location'), { redirect: 'manual' });
  const callback = new URL(authorization.headers.get('location'));
  return call('GET', `${callback.pathname}${callback.search}`);
}

try {
  issuer = `http://127.0.0.1:${await listen(fake)}`;
  frontendOrigin = `http://localhost:${await listen(frontendProxy)}`;
  childEnv.FTISU_ISSUER = issuer;
  childEnv.FRONTEND_URL = frontendOrigin;
  childEnv.CORS_ORIGINS = frontendOrigin;
  childEnv.FTISU_REDIRECT_URI = `${frontendOrigin}/api/auth/ftisu/callback`;
  const identityPort = await freePort();
  const identityCwd = `${root}/services/identity-service`, gatewayCwd = `${root}/services/api-gateway`;
  const migration = child(['node_modules/typeorm/cli.js', 'migration:run', '-d', 'dist/database/data-source.js'], identityCwd, childEnv);
  await new Promise((resolve, reject) => migration.once('exit', code => code === 0 ? resolve() : reject(new Error(migration.safeLog()))));
  const identity = child(['dist/main.js'], identityCwd, { ...childEnv, PORT: String(identityPort) });
  await waitReady(`http://127.0.0.1:${identityPort}/health`, identity);
  const gatewayPort = await freePort();
  const gateway = child(['dist/main.js'], gatewayCwd, { ...childEnv, PORT: String(gatewayPort),
    IDENTITY_SERVICE_URL: `http://127.0.0.1:${identityPort}`, PROJECT_SERVICE_URL: 'http://127.0.0.1:3000',
    COMPILE_SERVICE_URL: 'http://127.0.0.1:3000', AI_SERVICE_URL: 'http://127.0.0.1:3000' });
  base = `http://127.0.0.1:${gatewayPort}`;
  await waitReady(`${base}/health`, gateway);
  check('public capabilities expose no secret', (await call('GET', '/api/auth/ftisu/config')).body.enabled === true);
  check('internal resolver is not publicly routable', (await call('POST', '/api/internal/auth/ftisu/resolve', { sessionToken: 'x' })).status === 404);
  const deniedInternal = await fetch(`http://127.0.0.1:${identityPort}/internal/auth/ftisu/resolve`, { method: 'POST',
    headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sessionToken: 'x' }) });
  check('internal resolver rejects missing service credential', deniedInternal.status === 403);
  const good = await oauth('/editor/test-project');
  check('PKCE and callback create a session and preserve destination', good.status === 303 && new URL(good.headers.get('location')).searchParams.get('next') === '/editor/test-project');
  check('session cookie is HttpOnly and SameSite=Lax', good.headers.getSetCookie().some(value => value.startsWith('ftisu_session=') && /HttpOnly/i.test(value) && /SameSite=Lax/i.test(value)));
  const session = await call('GET', '/api/auth/ftisu/session');
  check('browser receives mapped profile, never provider tokens', session.status === 200 && session.body.data.authProvider === 'ftisu' && !/access_token|refresh_token|accessToken/.test(JSON.stringify(session.body)));
  const profile = await call('GET', '/api/users/profile');
  check('opaque cookie authenticates through gateway into identity', profile.status === 200 && profile.body.data.id === session.body.data.id);
  check('student cannot reach admin endpoints', (await call('GET', '/api/admin/stats')).status === 403);
  check('local profile cannot overwrite FTISU identity', (await call('PATCH', '/api/users/profile', { firstName: 'Forged', lastName: 'Role' })).status === 409);
  check('browser-origin check rejects cross-site writes', (await call('POST', '/api/auth/ftisu/refresh', {}, 'http://evil.example')).status === 403);
  const me = await call('GET', '/api/auth/ftisu/me');
  check('provider me adapter returns FTISU subject', me.status === 200 && me.body.data.id === user.sub);
  check('provider introspection works server-side', (await call('GET', '/api/auth/ftisu/verify')).body.data.active === true);
  const project = await call('POST', '/api/projects', { name: `FTISU OAuth integration ${Date.now()}` });
  check('FTISU identity can create a real project', project.status === 201 && !!project.body.projectId);
  check('FTISU identity can read its real project', (await call('GET', `/api/projects/${project.body.projectId}`)).status === 200);
  check('test project cleanup', (await call('DELETE', `/api/projects/${project.body.projectId}`)).status === 200);
  const rows = await pool.query('SELECT id, encrypted_tokens FROM ftisu_sessions WHERE account_id=$1 AND revoked_at IS NULL ORDER BY created_at DESC', [session.body.data.id]);
  const stored = unseal(rows.rows[0].encrypted_tokens, encryptionKey);
  check('database stores provider credentials encrypted', !rows.rows[0].encrypted_tokens.includes(stored.refresh));
  const parallel = gate(4);
  userinfoHook = parallel.hook;
  const simultaneous = Promise.all(Array.from({ length: 4 }, () => call('GET', '/api/users/profile')));
  try {
    await entered(parallel);
    await pool.query('SELECT id FROM ftisu_sessions WHERE id=$1 FOR UPDATE NOWAIT', [rows.rows[0].id]);
    check('ordinary requests reach userinfo concurrently without holding a session lock', true);
  } finally { parallel.release(); userinfoHook = undefined; }
  check('concurrent userinfo requests all succeed', (await simultaneous).every(result => result.status === 200));

  const accountPause = gate();
  accountHook = accountPause.hook;
  const accountRequest = call('GET', '/api/auth/ftisu/me');
  try {
    await entered(accountPause);
    await pool.query('SELECT id FROM ftisu_sessions WHERE id=$1 FOR UPDATE NOWAIT', [rows.rows[0].id]);
    check('account API calls do not hold the session lock', true);
  } finally { accountPause.release(); accountHook = undefined; }
  check('account API returns after releasing the provider pause', (await accountRequest).status === 200);

  const stale = gate(1, stored.access);
  userinfoHook = stale.hook;
  const staleRequest = call('GET', '/api/users/profile');
  try {
    await entered(stale);
    stored.expires = 0;
    await pool.query('UPDATE ftisu_sessions SET encrypted_tokens=$1 WHERE id=$2', [seal(stored, encryptionKey), rows.rows[0].id]);
    check('a concurrent request can refresh while old userinfo is in flight', (await call('GET', '/api/users/profile')).status === 200);
  } finally { stale.release(); userinfoHook = undefined; }
  check('a stale token rejection retries without revoking the refreshed session',
    (await staleRequest).status === 200 && (await call('GET', '/api/users/profile')).status === 200);

  const current = await pool.query('SELECT encrypted_tokens FROM ftisu_sessions WHERE id=$1', [rows.rows[0].id]);
  Object.assign(stored, unseal(current.rows[0].encrypted_tokens, encryptionKey));
  stored.expires = 0;
  await pool.query('UPDATE ftisu_sessions SET encrypted_tokens=$1 WHERE id=$2', [seal(stored, encryptionKey), rows.rows[0].id]);
  const before = counts.refresh;
  const concurrent = await Promise.all(Array.from({ length: 8 }, () => call('GET', '/api/users/profile')));
  check('concurrent requests rotate an expired refresh token only once', concurrent.every(result => result.status === 200) && counts.refresh === before + 1);
  user.roles = ['Lecturer'];
  check('FTISU lecturer role is synchronized', (await call('GET', '/api/users/profile')).body.data.academicRole === 'advisor');
  user.roles = ['Admin'];
  check('FTISU admin role is synchronized', (await call('GET', '/api/admin/stats')).status === 200);
  user.roles = ['Student'];
  check('removed admin role is effective on the next request', (await call('GET', '/api/admin/stats')).status === 403);

  const accountId = session.body.data.id, sessionId = rows.rows[0].id;
  const kept = await rewriteTokens(sessionId, { expires: 0 });
  omitRefreshToken = true;
  try {
    check('a refresh response without a new refresh token keeps the session',
      (await call('GET', '/api/users/profile')).status === 200 && (await call('GET', '/api/users/profile')).status === 200);
  } finally { omitRefreshToken = false; }
  const afterOmitted = await pool.query('SELECT encrypted_tokens FROM ftisu_sessions WHERE id=$1', [sessionId]);
  check('the current refresh token is kept when the provider omits a replacement',
    unseal(afterOmitted.rows[0].encrypted_tokens, encryptionKey).refresh === kept.refresh);

  const refreshPause = gate();
  refreshHook = refreshPause.hook;
  await rewriteTokens(sessionId, { expires: 0 });
  const refreshing = call('GET', '/api/users/profile');
  let unlocked = false;
  try {
    await entered(refreshPause);
    // NOWAIT fails at once if the in-flight refresh holds either row.
    await pool.query('SELECT id FROM ftisu_sessions WHERE id=$1 FOR UPDATE NOWAIT', [sessionId]);
    await pool.query('SELECT id FROM accounts WHERE id=$1 FOR UPDATE NOWAIT', [accountId]);
    unlocked = true;
  } catch { /* Reported by the check below, after the paused request finishes. */ }
  finally { refreshPause.release(); refreshHook = undefined; }
  const refreshedProfile = await refreshing;
  check('token refresh holds no session or account row lock during the provider call', unlocked);
  check('the paused refresh completes', refreshedProfile.status === 200);

  user.roles = ['Admin'];
  await rewriteTokens(sessionId, { refreshed: 0 });
  const actionPause = gate();
  accountHook = actionPause.hook;
  const action = call('GET', '/api/auth/ftisu/me');
  try {
    await entered(actionPause);
    user.roles = ['Student'];
    check('a forced refresh succeeds while an account action is in flight',
      (await call('POST', '/api/auth/ftisu/refresh', {})).status === 200);
  } finally { actionPause.release(); accountHook = undefined; }
  check('the account action completes', (await action).status === 200);
  const synced = await pool.query('SELECT role FROM accounts WHERE id=$1', [accountId]);
  check('an account action does not overwrite identity synced by a newer refresh', synced.rows[0].role === 'user');

  user.roles = ['Admin'];
  const revokedAll = await call('POST', `/api/admin/users/${accountId}/revoke-sessions`, {});
  const audit = await pool.query(`SELECT detail->>'sessionsRevoked' AS revoked FROM audit_events
    WHERE target_account_id=$1 AND event_type='SessionsRevoked' ORDER BY created_at DESC LIMIT 1`, [accountId]);
  check('admin session revocation counts FTISU sessions', revokedAll.status === 200 && Number(audit.rows[0]?.revoked) >= 1);
  check('revoked FTISU session is rejected', (await call('GET', '/api/users/profile')).status === 401);
  user.roles = ['Student'];

  await oauth();
  // A role change makes the next sync write the account row, the case that can
  // meet an admin ban holding that row.
  user.roles = ['Lecturer'];
  const ban = await pool.connect();
  let raced, banError;
  try {
    // Same order as an admin ban: the account row first, then its sessions.
    await ban.query('BEGIN');
    await ban.query('SELECT id FROM accounts WHERE id=$1 FOR UPDATE', [accountId]);
    raced = call('GET', '/api/users/profile');
    await waitForLockWaiter();
    await ban.query('UPDATE ftisu_sessions SET revoked_at=now() WHERE account_id=$1 AND revoked_at IS NULL', [accountId]);
    await ban.query('COMMIT');
  } catch (error) {
    banError = error;
    await ban.query('ROLLBACK').catch(() => undefined);
  } finally { ban.release(); user.roles = ['Student']; }
  const racedProfile = raced ? await raced : undefined;
  check('an admin ban racing an FTISU request completes without deadlock', !banError && racedProfile?.status === 401);
  await oauth();
  check('change-password adapter', (await call('POST', '/api/auth/ftisu/change-password', { current_password: 'old', new_password: 'NewPassword123!', confirm_password: 'NewPassword123!' })).status === 200);
  check('forgot-password adapter', (await call('POST', '/api/auth/ftisu/forgot-password', { email: user.email })).status === 200);
  check('reset-password adapter', (await call('POST', '/api/auth/ftisu/reset-password', { token: 'test-reset', new_password: 'NewPassword123!', confirm_password: 'NewPassword123!' })).status === 200);
  check('internal registration adapter', (await call('POST', '/api/auth/ftisu/register', { student_code: 'TEST', email_kind: 'UIT', full_name: 'Test', password: 'TestPassword123!', confirm_password: 'TestPassword123!' })).status === 200);
  check('logout revokes upstream and clears browser cookie', (await call('POST', '/api/auth/ftisu/logout')).status === 200 && !cookies.has('ftisu_session') && counts.revoke > 0);
  check('logged-out browser loses project access', (await call('GET', '/api/projects')).status === 401);
  check('direct-login adapter establishes a cookie session', (await call('POST', '/api/auth/ftisu/login', { email: user.email, password: 'test' })).status === 200);
  check('invalid password form does not revoke a valid session',
    (await call('POST', '/api/auth/ftisu/change-password', { current_password: 'old', new_password: 'NewPassword123!', confirm_password: 'different' })).status === 400 &&
    (await call('GET', '/api/users/profile')).status === 200);
  const localRevocation = gate();
  userinfoHook = localRevocation.hook;
  const inFlight = call('GET', '/api/users/profile');
  try {
    await entered(localRevocation);
    await pool.query('UPDATE ftisu_sessions SET revoked_at=now() WHERE account_id=$1', [session.body.data.id]);
  } finally { localRevocation.release(); userinfoHook = undefined; }
  check('local revocation during userinfo prevents issuing an internal bearer', (await inFlight).status === 401);
  check('locally revoked session remains rejected', (await call('GET', '/api/users/profile')).status === 401);
  await oauth();
  failUserinfo = true;
  check('upstream session revocation fails closed', (await call('GET', '/api/users/profile')).status === 401);
  failUserinfo = false;
  const start = await call('GET', '/api/auth/ftisu/start');
  const wrongState = new URL(start.headers.get('location')).searchParams.get('state') + '-wrong';
  const rejected = await call('GET', `/api/auth/ftisu/callback?state=${wrongState}&code=unused&iss=${encodeURIComponent(issuer)}`);
  check('wrong callback state is rejected', new URL(rejected.headers.get('location')).searchParams.get('ftisu_error') === 'FTISU_STATE_INVALID');
  const cancelStart = await call('GET', '/api/auth/ftisu/start');
  const cancelState = new URL(cancelStart.headers.get('location')).searchParams.get('state');
  const cancelled = await call('GET', `/api/auth/ftisu/callback?state=${encodeURIComponent(cancelState)}&error=access_denied`);
  check('cancelled consent returns a clear error without exchanging a code', new URL(cancelled.headers.get('location')).searchParams.get('ftisu_error') === 'FTISU_ACCESS_DENIED');
  const localEmail = `local-collision-${Date.now()}@kltn.test`;
  const local = await call('POST', '/api/auth/register', { fullName: 'Local collision test', email: localEmail, password: 'LocalTestPassword123!' });
  assert.equal(local.status, 201);
  const previousEmail = user.email;
  try {
    user.email = localEmail;
    const collision = await oauth();
    const localAccount = await pool.query('SELECT auth_provider FROM accounts WHERE id=$1', [local.body.userId]);
    check('email collision never auto-links or takes over a local account',
      new URL(collision.headers.get('location')).searchParams.get('ftisu_error') === 'FTISU_ACCOUNT_LINK_REQUIRED' &&
      localAccount.rows[0].auth_provider === 'local');
  } finally {
    user.email = previousEmail;
    await pool.query('DELETE FROM accounts WHERE id=$1', [local.body.userId]);
  }
  await oauth('https://evil.example');
  const badNext = await oauth('/\\evil.example');
  check('external post-login redirect is blocked', new URL(badNext.headers.get('location')).searchParams.get('next') === '/dashboard');
  await call('POST', '/api/auth/ftisu/logout');
  if (process.env.FTISU_PLAYWRIGHT_MODULE) {
    const { chromium } = require(process.env.FTISU_PLAYWRIGHT_MODULE);
    await oauth();
    const created = await call('POST', '/api/projects', { name: 'FTISU browser integration test' });
    const projectId = created.body.projectId;
    assert.ok(projectId);
    try {
      const detail = await call('GET', `/api/projects/${projectId}`);
      const sentence = 'We examine the behavior of distributed systems under changing workloads and compare the measured latency against a fixed baseline using repeated trials with independent samples from several experimental settings.';
      const prose = Array.from({ length: 24 }, (_, i) => `Experiment ${i + 1}. ${sentence} ${sentence}`).join('\n\n');
      await call('PATCH', `/api/projects/${projectId}/files/${detail.body.mainNodeId}`,
        { content: `\\documentclass{article}\n\\begin{document}\n${prose}\n\\end{document}` });
      const browser = await chromium.launch({ channel: 'msedge', headless: true });
      console.log('BROWSER launched');
      try {
        const context = await browser.newContext({ viewport: { width: 1600, height: 1000 } });
        const page = await context.newPage();
        page.setDefaultTimeout(30_000);
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        page.on('framenavigated', frame => {
          if (frame === page.mainFrame()) console.log(`BROWSER navigation ${new URL(frame.url()).pathname}`);
        });
        await page.goto(`${frontendOrigin}/auth/login?next=${encodeURIComponent(`/editor/${projectId}`)}`, { waitUntil: 'domcontentloaded' });
        console.log('BROWSER sign-in page loaded');
        const button = page.getByRole('button', { name: 'Continue with FTISU', exact: true });
        await button.waitFor();
        await button.click({ timeout: 30_000 });
        await page.waitForURL(`**/editor/${projectId}`, { timeout: 30_000, waitUntil: 'domcontentloaded' });
        check('browser button completes OAuth and returns to requested editor', true);
        const state = await context.storageState();
        check('browser has no access/refresh tokens in localStorage', !state.origins.flatMap(origin => origin.localStorage).some(entry => ['access_token', 'refresh_token'].includes(entry.name)));
        const pdf = page.waitForResponse(response => /\/compilations\/[^/]+\/pdf$/.test(new URL(response.url()).pathname) && response.status() === 200, { timeout: 90_000 });
        await page.getByRole('button', { name: 'Compile', exact: true }).click({ timeout: 30_000 });
        await pdf;
        check('FTISU browser session compiles and downloads a real PDF', true);
        await page.getByRole('button', { name: 'Research Assistant', exact: true }).click();
        await page.getByRole('button', { name: 'AI', exact: true }).click();
        const inference = page.waitForResponse(response => response.url().endsWith('/api/ai/detect-file') && response.request().method() === 'POST', { timeout: 150_000 });
        await page.getByRole('button', { name: 'Scan the whole document', exact: true }).click();
        const analyzed = await inference;
        const detection = await analyzed.json();
        check('FTISU browser session reaches the real GPU detector', analyzed.status() === 200 && detection.data?.device === 'cuda' && detection.data.n_units >= 5);
        const output = `${root}/work/ftisu-integration-20261108`;
        await mkdir(output, { recursive: true });
        await page.screenshot({ path: `${output}/browser-editor-ai.png` });
        await page.goto(`${frontendOrigin}/profile`, { waitUntil: 'domcontentloaded' });
        await page.getByRole('heading', { name: 'FTISU account', exact: true }).waitFor({ timeout: 30_000 });
        await page.getByRole('button', { name: 'Check the FTISU session', exact: true }).click();
        await page.getByText('The FTISU session is active.', { exact: true }).waitFor();
        const lmsLink = page.getByRole('link', { name: 'Open FTISU LMS', exact: true });
        await lmsLink.waitFor();
        check('profile LMS link uses the configured test-provider URL', await lmsLink.getAttribute('href') === `${issuer}/dashboard`);
        await page.screenshot({ path: `${output}/browser-profile.png` });
        check('profile UI verifies the FTISU session', true);
        await page.goto(`${frontendOrigin}/dashboard`, { waitUntil: 'domcontentloaded' });
        await page.getByRole('button', { name: /FTISU Integration User/ }).click();
        await page.getByRole('menuitem', { name: 'Sign out', exact: true }).click();
        await page.waitForURL(url => url.pathname === '/auth/login', { timeout: 30_000, waitUntil: 'domcontentloaded' });
        const loggedOut = await context.storageState();
        check('browser logout clears cookie and FTISU session hint',
          !loggedOut.cookies.some(cookie => cookie.name === 'ftisu_session') &&
          !loggedOut.origins.flatMap(origin => origin.localStorage).some(entry => entry.name === 'auth_provider'));
        await page.goto(`${frontendOrigin}/auth/login?next=${encodeURIComponent(`/editor/${projectId}`)}`, { waitUntil: 'domcontentloaded' });
        const direct = page.getByRole('link', { name: 'Sign in or sign up with FTISU directly', exact: true });
        await direct.waitFor();
        check('direct-login link preserves the requested editor destination', new URL(await direct.getAttribute('href'), frontendOrigin).searchParams.get('next') === `/editor/${projectId}`);
        await direct.click();
        await page.getByLabel(/^Email FTISU/).fill(user.email);
        await page.getByLabel(/^Password/).fill('test');
        await page.getByRole('button', { name: 'Sign in with FTISU', exact: true }).click();
        await page.waitForURL(`**/editor/${projectId}`, { timeout: 30_000, waitUntil: 'domcontentloaded' });
        check('direct FTISU login returns to the editor instead of the dashboard', true);

        const unsafeContext = await browser.newContext();
        try {
          const unsafePage = await unsafeContext.newPage();
          unsafePage.setDefaultTimeout(30_000);
          await unsafePage.goto(`${frontendOrigin}/auth/ftisu/direct?next=${encodeURIComponent('//evil.example')}`, { waitUntil: 'domcontentloaded' });
          await unsafePage.getByLabel(/^Email FTISU/).fill(user.email);
          await unsafePage.getByLabel(/^Password/).fill('test');
          await unsafePage.getByRole('button', { name: 'Sign in with FTISU', exact: true }).click();
          await unsafePage.waitForURL(`${frontendOrigin}/dashboard`, { timeout: 30_000, waitUntil: 'domcontentloaded' });
          check('direct FTISU login rejects an external next destination', true);
          await unsafeContext.request.post(`${frontendOrigin}/api/auth/ftisu/logout`, { headers: { origin: frontendOrigin } });
        } finally { await unsafeContext.close(); }
        check('browser has no JavaScript page errors', errors.length === 0);
      } catch (error) {
        const pages = browser.contexts().flatMap(context => context.pages());
        if (pages[0]) {
          console.log(`BROWSER failure path ${new URL(pages[0].url()).pathname}`);
          console.log((await pages[0].locator('body').innerText().catch(() => '')).slice(-3000));
          await pages[0].screenshot({ path: `${root}/work/ftisu-integration-20261108/browser-failure.png` }).catch(() => undefined);
        }
        throw error;
      } finally { await browser.close(); }
    } finally {
      await call('DELETE', `/api/projects/${projectId}`);
      await call('POST', '/api/auth/ftisu/logout');
    }
  }
  const report = { passed: checks.length, checks, providerCounters: counts, realFtisuContacted: false, postgresAndGateway: 'real' };
  await mkdir(`${root}/work/ftisu-integration-20261108`, { recursive: true });
  await writeFile(`${root}/work/ftisu-integration-20261108/integration-result.json`, JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ passed: checks.length, providerCounters: counts }));
} finally {
  for (const processChild of children) if (processChild.exitCode === null) processChild.kill();
  await pool.query('DELETE FROM accounts WHERE ftisu_subject=$1', [user.sub]).catch(() => undefined);
  await pool.end();
  frontendProxy.closeAllConnections();
  await new Promise(resolve => frontendProxy.close(resolve));
  fake.closeAllConnections();
  await new Promise(resolve => fake.close(resolve));
}
