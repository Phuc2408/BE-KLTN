# Identity service

NestJS service responsible for accounts, credentials, access tokens, refresh
sessions, password reset, the current-user profile, and administrator account
controls. It owns PostgreSQL database `identity_db` and does not read another
service's database.

## Public endpoints

Canonical auth follows the FTISU schema; see [wire contract and rollout](../../docs/integrations/auth-contract.md).
Browser local/FTISU sessions use opaque HttpOnly cookies. Endpoints match `contracts/openapi.yaml`:

- `POST /api/v1/auth/register|login|refresh|logout|forgot-password|reset-password|change-password|verify`
- `GET /api/v1/auth/me`, `GET /api/v1/oauth/jwks`
- `GET /api/auth/config`, `GET /api/auth/local/session`, `POST /api/auth/local/refresh|logout`
- FTISU OAuth/BFF: `/api/auth/ftisu/*`, including explicit `POST .../link/start`
- Old `/api/auth/login|register|refresh|logout|forgot-password|reset-password` remain deprecated compatibility endpoints.
- `GET /api/users/profile`
- `PATCH /api/users/profile`
- `GET /api/admin/stats`
- `GET /api/admin/users`
- `PATCH /api/admin/users/{userId}/status`
- `POST /api/admin/users/{userId}/password-reset`
- `POST /api/admin/users/{userId}/revoke-sessions`
- `GET /api/admin/audit-logs`
- `GET /health`

## Run on the host

Start PostgreSQL from the repository root, then run the service:

```powershell
docker compose --env-file deploy/local/.env -f deploy/local/compose.yaml up -d postgres
Copy-Item services/identity-service/.env.example services/identity-service/.env
Set-Location services/identity-service
npm ci
npm run auth:create-key
npm run migration:run
npm run start:dev
```

## Run in Docker Compose

From the repository root:

```powershell
docker compose --env-file deploy/local/.env -f deploy/local/compose.yaml up -d --build identity-service
docker compose --env-file deploy/local/.env -f deploy/local/compose.yaml logs -f identity-service
```

In Compose the service is internal: it publishes no port and is reachable only
from the backend network. Call it through the gateway at
`http://localhost:3000/api`, and run the smoke test the same way:

```powershell
$env:IDENTITY_BASE_URL = "http://localhost:3000/api"
npm run test:smoke
```

`TRUST_PROXY_HOPS=1` makes session and audit records store the client address
forwarded by the gateway instead of the gateway's own. Keep it `0` whenever the
service is reachable without the gateway in front, or clients could forge it.

## Administrator access

No HTTP endpoint grants the `admin` role. The first administrator is promoted
by an operator with database access:

```powershell
npm run admin:grant -- operator@example.com
```

Administrator rights never imply project access; see
`contracts/authorization.md`.

## Module layout

| Module | Owns |
|---|---|
| `auth` | credentials, access tokens, refresh sessions, password reset; exports `AccessTokenGuard` and `TokenService` |
| `users` | current-user profile |
| `admin` | administrator account controls and the audit log |
| `health` | liveness probe |

Each module holds its own `*.module.ts`, `*.controller.ts`, `*.service.ts`, and
`*.repository.ts`. Services hold business rules, repositories hold SQL and
transactions, and a controller never reaches a repository directly. `users` and
`admin` import `AuthModule` for the bearer-token guard. See
[ADR 0001](../../docs/adr/0001-flat-nestjs-module-layout.md).

## Security behavior

- Passwords are stored as salted `scrypt` hashes.
- Refresh tokens are opaque, hashed before persistence, rotated on every use,
  and their entire family is revoked when reuse is detected.
- Password reset consumes a one-time token and revokes all sessions.
- Forgot-password responses do not reveal whether an email exists.
- `RETURN_PASSWORD_RESET_URL` is for local development only and must be `false`
  outside development. Canonical recovery always omits resetUrl and sends SMTP
  email; Compose uses Mailpit locally. FTISU handles its own recovery email.
- An administrator cannot ban their own account, which keeps at least one
  active administrator in place.
- Banning revokes every refresh session of the target account in the same
  transaction.
- Administrator actions write immutable `audit_events` rows holding actor,
  target, request ID, and a sanitized detail snapshot, never tokens or secrets.
- `GET /admin/users` is capped at 200 rows because the contract defines no
  pagination for it.
- TypeORM schema synchronization is disabled. Schema changes require migrations.

## Quality checks

```powershell
npm run lint
npm test
npm run test:smoke
npm run build
npm audit --omit=dev
```
