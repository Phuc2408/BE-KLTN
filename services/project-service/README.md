# Project service

NestJS service responsible for projects, their file tree, project membership,
and the conference review workflow. It owns PostgreSQL database `project_db` and
does not read another service's database. User ids, and the account and academic
roles that conferences check, come from access tokens issued by identity-service.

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
- `POST /api/projects/{projectId}/assets` (multipart `file`, optional `parentId`)
- `GET /api/projects/{projectId}/assets/{nodeId}`
- `GET /api/projects/{projectId}/members`
- `PATCH /api/projects/{projectId}/members/{memberId}`
- `DELETE /api/projects/{projectId}/members/{memberId}`
- `GET /api/projects/{projectId}/invitations`
- `POST /api/projects/{projectId}/invitations`
- `DELETE /api/projects/{projectId}/invitations/{invitationId}`
- `GET /api/invitations/{token}` (no sign-in required)
- `POST /api/invitations/{token}/accept`
- `POST /api/invitations/{token}/decline`
- `GET /health`

Conferences, their groups, papers and in-app notifications, under
`/api/conferences`, `/api/papers` and `/api/notifications`, are described in
[`contracts/frontend-workflows.md`](../../contracts/frontend-workflows.md#conference-review-workflow)
until OpenAPI covers them. Paper PDFs and comment images are stored in the
assets bucket under their version and attachment ids.

Not yet implemented: collaboration endpoints.

## Internal API

`contracts/internal/project-service.yaml` defines three routes for other
services, served outside the `/api` prefix so api-gateway never proxies them:

- `GET /internal/projects/{projectId}/members/{userId}`: role and project status
- `GET /internal/projects/{projectId}/compile-source`: text files, short-lived
  asset download URLs, and the main entry path
- `PUT /internal/projects/{projectId}/compile-result`: latest finished compile

Every call needs the shared `X-Internal-Token` (`INTERNAL_API_TOKEN`). A file's
`pdfUrl` points at the newest job that produced a PDF and survives a later
failed build, whose error is `lastError`; a result older than the stored one is
ignored.

## Access rules

Roles follow `contracts/authorization.md`:

| Operation | Roles |
|---|---|
| Read project, tree, files, assets, and members; clone | owner, editor, viewer |
| Create, rename, delete nodes; save files; upload assets; set main entry | owner, editor |
| Rename, change status, delete the project | owner |
| Invite, revoke, change member roles, remove members | owner |

## Invitations

- Only a SHA-256 hash of the invitation token is stored. The raw token appears
  once, as `inviteUrl` in the create response, until notification-service sends
  it by email. Listing invitations never returns links.
- Inviting an email that already has an open invitation re-sends it with a new
  token, role, and seven-day deadline; the previous link stops working.
- Accepting or declining requires signing in with the invited email. Accepting
  marks the invitation and adds the member in one transaction.
- `expired` is not stored: it is a pending invitation past its deadline.
- The owner cannot be demoted or removed, and no role change grants `owner`.

## Files and assets

- After the role check, a node that is not in the project answers
  `404 NODE_NOT_FOUND`. The root node is renamed and deleted only through the
  project endpoints.
- A save whose `baseRevision` is older than the stored file answers
  `409 FILE_REVISION_CONFLICT`; a save without `baseRevision` always overwrites.
- Archived and trashed projects are read-only (`409 PROJECT_STATE_CONFLICT`)
  until restored; status changes, deletion, and sharing still work.
- Renaming or deleting the main entry so it is no longer a `.tex` file clears it.
- Asset bytes live in the S3-compatible bucket `ASSETS_BUCKET` (MinIO locally),
  in an object named by the node id. Uploads are limited to 10 MB
  (`413 UPLOAD_TOO_LARGE`). The upload response's `path` is relative to the
  project root, ready for `\includegraphics`.
- Downloads are always sent as attachments, so an uploaded HTML or SVG file
  never renders from the API origin.
- Deleting a node or a project removes its objects; cloning copies them. A
  failed object removal only leaves an unreachable object and is logged.

Member names and emails are copied from the access token's `name` and `email`
claims when the user becomes a member. They are a snapshot: a later profile
edit in identity-service does not change them.

An unknown project and a project the caller cannot use both return
`403 PROJECT_FORBIDDEN`, so a response never reveals whether someone else's
project exists.

## Run on the host

Start PostgreSQL and MinIO from the repository root, then run the service:

```powershell
docker compose --env-file deploy/local/.env -f deploy/local/compose.yaml up -d postgres minio-init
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
├── app.module.ts            # database provider; imports the feature modules
├── database/data-source.ts  # shared by the app and the migration CLI
├── modules/
│   ├── projects/            # projects, roles (interfaces/), asset storage
│   ├── files/               # project tree, text files, assets
│   ├── sharing/             # members and invitations
│   ├── internal/            # compile/AI API behind X-Internal-Token
│   └── health/
└── shared/                  # auth guard, environment, errors, validation, shared DTOs
```

Each feature module follows `controller -> service -> repository`, with one
request or response DTO class per file in its `dto/` folder; see
[ADR 0003](../../docs/adr/0003-request-response-dtos.md).

Repositories use plain SQL; schema changes go in `migrations/`.

## Quality checks

```powershell
npm run lint
npm test
npm run build
npm audit --omit=dev
```

`npm run test:smoke` exercises projects, files, assets, and sharing end to end
through a running gateway (`PROJECT_BASE_URL`, default
`http://localhost:3000/api`). It signs in three new accounts, so wait a minute
between runs to stay under the gateway's sign-in rate limit.
