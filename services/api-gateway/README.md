# API gateway

The frontend's single entry point at `http://localhost:3000/api`. It owns no
data; all logic is in `src/gateway.ts`.

- **Routing** by path prefix: `/api/auth`, `/api/users`, `/api/admin` go to the
  identity service; `/api/projects` and `/api/invitations` to the project
  service; `/api/ai` and `/api/research` to the AI research service. An unknown
  prefix answers `404 ROUTE_NOT_FOUND`, a service without a URL configured
  answers `503 DEPENDENCY_UNAVAILABLE`.
- **Authentication**: every route except the contract's public ones needs a
  valid access token (`401 AUTH_ACCESS_TOKEN_INVALID`); `/api/admin` also needs
  the admin role (`403 ADMIN_REQUIRED`). Public routes ignore tokens, because
  the frontend sends its expired token to `/auth/refresh`. Services still
  verify the forwarded token themselves.
- **Banned accounts**: a token whose account was banned after it was issued
  answers `423 ACCOUNT_BANNED`. The gateway reads the ban from Redis (see
  `contracts/authorization.md`); if Redis is unreachable, authenticated routes
  answer `503 DEPENDENCY_UNAVAILABLE` instead of letting the request through.
- **Rate limiting** in memory: 300 requests per minute per address overall, 10
  per minute on register, login, forgot-password, and reset-password. Limits
  are per gateway instance.
- **CORS** is decided by the gateway; CORS headers from services are dropped.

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
