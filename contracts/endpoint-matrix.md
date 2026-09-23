# Frontend endpoint matrix

Last updated: 2026-09-23

The API gateway and the four implemented services are ready for the flows below.
The remaining work is in `FE-KLTN`: use the canonical paths and compile polling
flow instead of the legacy project/file routes.

| Area | Canonical gateway API | Backend | FE action |
|---|---|---|---|
| Auth | `/auth/register`, `/auth/login`, `/auth/refresh`, `/auth/logout` | Implemented | Use access token for protected calls; retain refresh flow. |
| Password | `/auth/forgot-password`, `/auth/reset-password` | Implemented | Development responses may contain `resetUrl`; production email is future scope. |
| Profile | `GET, PATCH /users/profile` | Implemented | Replace any local-only profile mutation. |
| Admin | `/admin/stats`, `/admin/users`, status/reset/revoke/audit routes | Implemented | Restrict UI to administrators. |
| Projects | `GET, POST /projects`, `GET, DELETE /projects/{projectId}` | Implemented | Use canonical project ID path. |
| Project actions | `PATCH .../title`, `POST .../clone`, `PATCH .../main-entry`, `PATCH .../status` | Implemented | Replace mock/local actions. |
| Tree | `GET .../tree`, `POST .../nodes`, `PATCH, DELETE .../nodes/{nodeId}` | Implemented | Do not use the old ambiguous `/projects/nodes` or `/projects/rename` routes. |
| Files | `GET, PATCH /projects/{projectId}/files/{nodeId}` | Implemented | PATCH is the non-realtime save path. |
| Assets | `POST /projects/{projectId}/assets`, `GET .../assets/{nodeId}` | Implemented | Replace `/projects/assets`; upload multipart `file`, then fetch with access token. |
| Compile | `POST /projects/{projectId}/compilations` | Implemented | Store returned `jobId`; do not derive PDF state from a file response. |
| Compile status | `GET /projects/{projectId}/compilations/{jobId}` | Implemented | Poll until `succeeded` or `failed`. |
| Compile PDF | `GET /projects/{projectId}/compilations/{jobId}/pdf` | Implemented | Fetch with `Authorization`, create a blob/object URL, then set the iframe source to that URL. |
| Sharing | `/projects/{projectId}/members` and `/invitations` routes | Implemented | Use owner/editor/viewer permissions from API errors and responses. |
| Invitation | `GET /invitations/{token}`, then `POST .../accept` or `.../decline` | Implemented | Keep lookup public; accept/decline requires sign-in. |
| Realtime | collaboration token and flush | Not implemented | Keep mocked/disabled until collaboration-service exists. |
| AI and research | `/ai/*`, `/research/*` | Not implemented | Gateway currently returns `503 DEPENDENCY_UNAVAILABLE`. |

## Required compile migration

```text
POST /projects/{projectId}/compilations
  → 202 { jobId }
GET  /projects/{projectId}/compilations/{jobId}
  → queued | running | succeeded | failed
GET  /projects/{projectId}/compilations/{jobId}/pdf
  → authenticated PDF bytes after succeeded
```

`pdfUrl` is a relative authenticated API path. Browsers do not attach a bearer
header to an iframe navigation, so the FE must fetch the PDF itself and use a
temporary object URL. Revoke that URL when the preview changes or unmounts.
