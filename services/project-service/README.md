# Project service

NestJS service responsible for projects, their file tree, and project
membership. It owns PostgreSQL database `project_db` and does not read another
service's database. User ids come from access tokens issued by
identity-service.

## Endpoints

Implemented so far, matching `contracts/openapi.yaml`:

- `GET /api/projects` (`view=all|shared|archived|trashed`, `search`)
- `POST /api/projects` creates a root node and a default `main.tex`
- `GET /api/projects/{projectId}`
- `DELETE /api/projects/{projectId}`
- `PATCH /api/projects/{projectId}/title`
- `POST /api/projects/{projectId}/clone`
- `PATCH /api/projects/{projectId}/main-entry`
- `PATCH /api/projects/{projectId}/status`
- `GET /api/projects/{projectId}/tree`
- `POST /api/projects/{projectId}/nodes`
- `PATCH /api/projects/{projectId}/nodes/{nodeId}`
- `DELETE /api/projects/{projectId}/nodes/{nodeId}`
- `GET /api/projects/{projectId}/files/{nodeId}`
- `PATCH /api/projects/{projectId}/files/{nodeId}`
- `GET /health`

Not yet implemented: assets, members, invitations, and collaboration endpoints.
`pdfUrl` and `lastError` on a file are empty until compile-service exists.

## Access rules

Roles follow `contracts/authorization.md`:

| Operation | Roles |
|---|---|
| Read project, tree, and files; clone | owner, editor, viewer |
| Create, rename, delete nodes; save files; set main entry | owner, editor |
| Rename, change status, delete the project | owner |

After the role check, a node that is not in the project answers
`404 NODE_NOT_FOUND`. The root node is renamed and deleted only through the
project endpoints. A save whose `baseRevision` is older than the stored file
answers `409 FILE_REVISION_CONFLICT`; a save without `baseRevision` always
overwrites.

Member names and emails are copied from the access token's `name` and `email`
claims when the user becomes a member. They are a snapshot: a later profile
edit in identity-service does not change them.

An unknown project and a project the caller cannot use both return
`403 PROJECT_FORBIDDEN`, so a response never reveals whether someone else's
project exists.

## Run on the host

Start PostgreSQL from the repository root, then run the service:

```powershell
docker compose --env-file deploy/local/.env -f deploy/local/compose.yaml up -d postgres
Copy-Item services/project-service/.env.example services/project-service/.env
Set-Location services/project-service
npm ci
npm run migration:run
npm run start:dev
```

In Compose the service publishes no port; call it through the gateway at
`http://localhost:3000/api`.

## Layout

```text
src/
├── main.ts
├── app.module.ts            # database provider and health check
├── database/data-source.ts  # shared by the app and the migration CLI
├── modules/projects/        # controller -> service -> repository
└── shared/                  # environment and error responses
```

Repositories use plain SQL; schema changes go in `migrations/`.

## Quality checks

```powershell
npm run lint
npm test
npm run build
```
