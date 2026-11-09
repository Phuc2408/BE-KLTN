# API gateway

The frontend's single entry point at `http://localhost:3000/api`. It owns no
data; routing and authentication are in `src/gateway.ts`.

- **Routing** by path prefix: `/api/auth`, `/api/users`, `/api/admin` go to the
  identity service; `/api/projects` and `/api/invitations` to the project
  service. `/api/projects/{projectId}/compilations[/...]` is matched first and
  goes to compile-service. `/api/ai/revisions` is matched before `/api/ai` and goes
  to the academic revision service via `REVISION_URL`. `/api/ai` and `/api/research`
  go to the internal `ai-service` via `AI_SERVICE_URL` (legacy
  `AI_RESEARCH_SERVICE_URL` is a fallback). Detection is implemented; other research
  modules answer 503. An unknown prefix answers `404 ROUTE_NOT_FOUND`.
- **Academic revision** (`src/revisions.ts`): the service has no authentication and
  no notion of users, so the gateway is its only access control. Unlike the other
  routes it does not forward responses untouched: it wraps them in the contract
  envelope, maps service errors to contract codes, and signs job ids with the user
  id, so a job stays private to the user who created it.
- **Authentication**: every route except the contract's public ones needs a
  valid access token (`401 AUTH_ACCESS_TOKEN_INVALID`); `/api/admin` also needs
  the admin role (`403 ADMIN_REQUIRED`). Public routes ignore tokens, because
  the frontend sends its expired token to `/auth/refresh`. Services still
  verify the forwarded token themselves.
- **Rate limiting** in memory: 300 requests per minute per address overall, 10
  per minute on register, login, forgot-password, and reset-password. Limits
  are per gateway instance.
- **CORS** is decided by the gateway; CORS headers from services are dropped.
- **Timeouts**: AI/research proxies use `AI_PROXY_TIMEOUT_MS` (120 seconds by
  default); other services keep 30 seconds. Startup model loading is handled by
  AI readiness rather than the first analysis request.

## Run

```powershell
Copy-Item .env.example .env
npm ci
npm run start:dev
```

Or from the repository root:
`docker compose --env-file deploy/local/.env -f deploy/local/compose.yaml up -d --build api-gateway`

## Checks

```powershell
npm run lint
npm test
npm run build
```
