# Frontend endpoint matrix

Last updated: 2026-10-30

Checked against current `FE-KLTN` service calls, hooks, transport routing and UI.
Backend status describes checked-in contracts/service routing, not a live
deployment test. Paths are relative to the gateway base URL (`/api` locally).
The canonical project/file/compile migration is complete in the FE.

| Area | Canonical gateway API | Backend | Current FE behavior |
|---|---|---|---|
| FTISU login/account | `/auth/ftisu/*` | Optional OAuth/OIDC + server-held session implemented; real client registration pending | Login/register button, callback completion, cookie session, profile/password tools. Direct login/registration stays disabled unless explicitly permitted. See [activation guide](../docs/integrations/ftisu.md). |
| Auth | `/auth/register`, `/auth/login`, `/auth/refresh`, `/auth/logout` | Implemented | Canonical calls, Bearer tokens, shared refresh/retry, safe internal `next` redirect. |
| Password | `/auth/forgot-password`, `/auth/reset-password` | Implemented | Connected forms; development response may contain `resetUrl`. |
| Profile | `GET, PATCH /users/profile` | Implemented; academic role extension pending | Loads profile and updates name fields. Conference creation additionally checks `academicRole`. |
| Admin | `/admin/stats`, `/admin/users`, status/reset/revoke/audit routes | Implemented | Uses `clientApi` `/admin/*`; admin guard, ban/unban, reset, session revocation, audit display. |
| Projects | `GET, POST /projects`, `GET, DELETE /projects/{projectId}` | Implemented | Canonical IDs; list sends `view=all/shared/archived/trashed` plus optional trimmed `search`. |
| Project actions | `PATCH .../title`, `POST .../clone`, `PATCH .../main-entry`, `PATCH .../status` | Implemented | Rename, clone, main-entry selection, archive, trash and restore are connected. |
| Blank project | `POST /projects` | Implemented | **Tạo dự án → Dự án trống** creates a starter project and opens its editor. |
| ZIP import | Existing project/tree/node/file/asset/main-entry APIs | No dedicated import endpoint needed | Extracts locally, preserves folders/assets, selects main entry, cleans up incomplete projects. See [workflow details](frontend-workflows.md#project-creation-and-zip-import). |
| Tree | `GET .../tree`, `POST .../nodes`, `PATCH, DELETE .../nodes/{nodeId}` | Implemented | Uses canonical project-scoped routes. |
| Files | `GET, PATCH /projects/{projectId}/files/{nodeId}` | Implemented | REST saves send `{ content, baseRevision? }` when realtime is not configured. |
| Assets | `POST /projects/{projectId}/assets`, `GET .../assets/{nodeId}` | Implemented | Multipart `file`, optional `parentId`; real preview fetches authenticated bytes and creates an object URL. |
| Compile | `POST /projects/{projectId}/compilations` | Implemented | Stores `jobId` and starts polling. |
| Compile status | `GET /projects/{projectId}/compilations/{jobId}` | Implemented | Polls every 750 ms, up to 60 attempts; handles success/failure/cancellation. Mock synthesizes status locally. |
| Compile PDF | `GET /projects/{projectId}/compilations/{jobId}/pdf` or returned `pdfUrl` | Implemented | Authenticated fetch, object URL preview, URL cleanup on replacement/unmount. |
| Sharing | `/projects/{projectId}/members` and `/invitations` routes | Implemented | Connected membership/invitation actions and owner/editor/viewer controls. |
| Invitation | `GET /invitations/{token}`, then `POST .../accept` or `.../decline` | Implemented | Public lookup; signed-in accept/decline. Separate from conference codes. |
| Realtime | Collaboration token and flush | Not implemented | Optional Yjs/Hocuspocus flow requires `NEXT_PUBLIC_COLLAB_URL`; leave unset for REST saves. Current mock has no token/flush handlers. |
| AI detection | `POST /ai/detect`, `POST /ai/detect-file` | Implemented by internal ai-service | Real mode calls the gateway for text/LaTeX and TXT/PDF. UI shows estimation, decision, HMM units and warnings; highlights reference normalized text. Full mock mode is explicitly labeled. |
| Academic revision | `POST /ai/revisions`, `GET`/`DELETE /ai/revisions/{jobId}`, `GET /ai/revisions/{jobId}/events`, `POST /ai/revisions/feedback` | Implemented by gateway and host revision service | No FE integration yet. Backend returns proposals for the writer to review and never edits the source. See [workflow](frontend-workflows.md#academic-revision). |
| Review, Guideline, Reference | Reserved `/research/review`, `/research/guideline`, `/research/references` | Not implemented | Calls local `mockResearchService` directly, not HTTP; Guideline reads PDF metadata only. |
| Removed research modules | Reserved `/research/plagiarism`, `/research/figures`; no report request | No active FE integration | **Đạo văn**, **Báo cáo**, **Hình** removed from navigation, overview and run-all; old components/reserved schemas may remain. |
| Conferences | `/conferences` and settings/member/invite-code routes | No gateway ownership/OpenAPI operations yet | FE screens/services implemented; intercepted by mock in both modes. See [conference contract](frontend-workflows.md#conference-review-workflow). |
| Paper review | `/conferences/{conferenceId}/papers`, `/papers/*` | No gateway ownership/OpenAPI operations yet | Mock-backed project attachment, PDF versions, pinned comments/images, decisions and completion. |
| Notifications | `GET /notifications`, `POST /notifications/read` | No gateway ownership/OpenAPI operations yet | Mock-backed bell polls every 30 seconds and on focus; recipient-specific read state. |

## Compile flow already used by the FE

```text
POST /projects/{projectId}/compilations
  → 202 { jobId, status }
GET  /projects/{projectId}/compilations/{jobId}
  → queued | running | succeeded | failed | cancelled
GET  /projects/{projectId}/compilations/{jobId}/pdf
  → authenticated PDF bytes after succeeded
```

`pdfUrl` is a relative authenticated API path. Browsers do not attach a bearer
header to an iframe navigation, so the FE must fetch the PDF itself and use a
temporary object URL. Revoke that URL when the preview changes or unmounts.

## Transport and remaining integration work

- With `NEXT_PUBLIC_USE_MOCK=true`, all `clientApi` requests use the mock.
  Otherwise only `/conferences`, `/papers` and
  `/notifications` calls are intercepted; the rest use the gateway.
- Review, Guideline and Reference call local mock functions independently of
  transport mode. Their retained UI must still be connected to research HTTP APIs.
- Axios unwraps `response.data` once. Profile/AI retain `{ success, message, data }`;
  project/conference/paper/notification operations return their typed bodies directly.
- [frontend-workflows.md](frontend-workflows.md) records the new FE DTOs,
  academic roles and workflow rules. Add these pending operations/schemas to
  OpenAPI before backend/client generation; they are not deployed API claims.
- Replace pending-endpoint interception only when each backend is ready.
  Implement collaboration-service before configuring the realtime URL.
- Normalize conference mock errors to `ErrorResponse` during backend integration;
  see [error-codes.md](error-codes.md#frontend-mock-compatibility).
