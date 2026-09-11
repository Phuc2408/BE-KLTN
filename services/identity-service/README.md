# Identity service

NestJS service responsible for accounts, credentials, access tokens, refresh
sessions, password reset, and the current-user profile. It owns PostgreSQL
database `identity_db` and does not read another service's database.

## Public endpoints

All endpoints match `contracts/openapi.yaml`:

- `POST /api/auth/register`
- `POST /api/auth/login`
- `POST /api/auth/refresh`
- `POST /api/auth/logout`
- `POST /api/auth/forgot-password`
- `POST /api/auth/reset-password`
- `GET /api/users/profile`
- `PATCH /api/users/profile`
- `GET /health`

## Run on the host

Start PostgreSQL from the repository root, then run the service:

```powershell
docker compose --env-file deploy/local/.env -f deploy/local/compose.yaml up -d postgres
Copy-Item services/identity-service/.env.example services/identity-service/.env
Set-Location services/identity-service
npm ci
npm run migration:run
npm run start:dev
```

## Run in Docker Compose

From the repository root:

```powershell
docker compose --env-file deploy/local/.env -f deploy/local/compose.yaml up -d --build identity-service
docker compose --env-file deploy/local/.env -f deploy/local/compose.yaml logs -f identity-service
```

The service is available at `http://localhost:3001`.

## Security behavior

- Passwords are stored as salted `scrypt` hashes.
- Refresh tokens are opaque, hashed before persistence, rotated on every use,
  and their entire family is revoked when reuse is detected.
- Password reset consumes a one-time token and revokes all sessions.
- Forgot-password responses do not reveal whether an email exists.
- `RETURN_PASSWORD_RESET_URL` is for local development only and must be `false`
  outside development. Notification delivery will be delegated to the future
  notification service.
- TypeORM schema synchronization is disabled. Schema changes require migrations.

## Quality checks

```powershell
npm run lint
npm test
npm run test:smoke
npm run build
npm audit --omit=dev
```
