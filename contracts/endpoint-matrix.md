# Frontend endpoint matrix

This matrix was derived from the services and types in `FE-KLTN/src` on
2026-09-10. `Implemented` describes the old gateway, not the target backend.

| Area | Method and path | Current state | Target note |
|---|---|---|---|
| Auth | `POST /auth/register` | Implemented | Keep |
| Auth | `POST /auth/login` | Implemented | Keep |
| Auth | `POST /auth/refresh` | Partial/client interceptor | Rotate refresh token |
| Auth | `POST /auth/logout` | Missing | Add session revocation |
| Auth | `POST /auth/forgot-password` | Mock | Add generic response to prevent enumeration |
| Auth | `POST /auth/reset-password` | Mock | Add one-use reset token |
| User | `GET /users/profile` | Implemented | Keep |
| User | `PATCH /users/profile` | Mock/partial | Add |
| Project | `GET, POST /projects` | Implemented | Include owned and shared projects |
| Project | `GET /projects/{id}` | Implemented | Keep as `GET /projects/{projectId}`; add role/main entry fields |
| Project | `PATCH /projects/{projectId}/title` | Mock | Add |
| Project | `POST /projects/{projectId}/clone` | Mock | Add |
| Project | `DELETE /projects/{projectId}/project` | Mock | FE must switch to `DELETE /projects/{projectId}` |
| Project | `PATCH /projects/{projectId}/main-entry` | Mock | Add |
| Project | `PATCH /projects/{projectId}/status` | Mock | Add |
| Tree | `GET /projects/{projectId}/tree` | Implemented | Keep |
| Tree | `POST /projects/nodes` | Implemented | FE must switch to `POST /projects/{projectId}/nodes`; returns `nodeId` |
| Tree | `PATCH /projects/rename` | Implemented | FE must switch to `PATCH /projects/{projectId}/nodes/{nodeId}` |
| Tree | `DELETE /projects/{id}` | Implemented | FE must switch to `DELETE /projects/{projectId}/nodes/{nodeId}` |
| File | `GET, PATCH /projects/file/{nodeId}` | Implemented | Switch to `/projects/{projectId}/files/{nodeId}`; PATCH is non-realtime fallback |
| Asset | `POST /projects/assets` | Implemented | Switch to `POST /projects/{projectId}/assets`; multipart upload |
| Asset | `GET /projects/assets/{nodeId}` | Implemented | Switch to `GET /projects/{projectId}/assets/{nodeId}`; streams bytes |
| Compile | `POST /projects/compile` | Implemented | Switch to `POST /projects/{projectId}/compilations` |
| Compile | `GET /projects/compile/{jobId}` | Missing | Add `GET /projects/{projectId}/compilations/{jobId}`; FE polls the job instead of file content |
| Compile | PDF preview via `pdfUrl` in an iframe | Implemented | Add `GET /projects/{projectId}/compilations/{jobId}/pdf`; FE fetches it with the access token and shows an object URL |
| Sharing | project members/invitations routes | Mock | Add owner/editor/viewer authorization |
| Invitation | `/invitations/{token}` actions | Mock | Public lookup; authenticated accept/decline |
| Realtime | collaboration token and flush | Mock | Add; see `asyncapi.yaml` |
| AI | `POST /ai/detect` | Mock | Add async timeout/rate limits |
| Research | five `/research/*` operations | Local mock only | Add stable HTTP boundary; guideline check must upload the actual guideline file, not only browser metadata |
| Admin | stats/users/status/reset/sessions/audit | Mock | Add admin-only policy and audit trail |

## Required frontend route migration

The old gateway mixed project and node resources under the same path segment.
The target contract intentionally does not preserve those ambiguous routes:

- Project deletion: `DELETE /projects/{projectId}`.
- Node mutation: `/projects/{projectId}/nodes/{nodeId}`.
- File content: `/projects/{projectId}/files/{nodeId}`.
- Assets: `/projects/{projectId}/assets[/nodeId]`.
- Compilation: `/projects/{projectId}/compilations[/jobId]`.

Update the FE service adapter when connecting it to the rebuilt backend. UI
components and domain types do not need to change.
