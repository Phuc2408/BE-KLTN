# Frontend endpoint matrix

Last updated: 2026-11-14

Checked against current `FE-KLTN` service calls, hooks, transport routing and UI.
Backend status describes checked-in contracts/service routing, not a live
deployment test. Paths are relative to the gateway base URL (`/api` locally).
The canonical project/file/compile migration is complete in the FE.

| Area | Canonical gateway API | Backend | Current FE behavior |
|---|---|---|---|
| FTISU login/account | `/auth/ftisu/*` | Optional OAuth/OIDC + server-held session implemented; real client registration pending | Login/register button, callback completion, cookie session, profile/password tools. Direct login/registration stays disabled unless explicitly permitted. See [activation guide](../docs/integrations/ftisu.md). |
| Auth | `/v1/auth/*`, `/auth/config`, `/auth/local/session|refresh|logout` | FTISU-compatible local schema; old `/auth/*` deprecated | snake_case TokenSet/User; browser uses HttpOnly cookies, shared refresh/retry and safe `next`. |
| Password | `/v1/auth/forgot-password|reset-password|change-password` | SMTP delivery, one-use reset, other-session revocation | No reset URL in API; forgot returns direct Message as documented by FTISU. |
| Profile/link | `GET, PATCH /users/profile`, `POST /auth/ftisu/link/start` | UUID AIO independent from opaque FTISU subject | Profile names local or provider-managed; explicit FTISU link keeps projects and revokes old local sessions. |
| Conference management | `/conferences`, settings/members/reviewers/groups/invites | Admin only for management | Lecturer sees assigned PDFs; students join their groups. No source ACL grant. |
| PDF review | `/papers/*`, `.../versions`, `.../review`, comments | Votes per PDF and current reviewer list; reply threads | Explicit versionId, unanimity, new PDF starts new round; student can reply anytime. |
| External submission | `POST /papers/{paperId}/external-submissions` | Assigned lecturer confirms approved current PDF, idempotent | “Đã nộp” separate from FINAL download; stores actor/time/version. |
| Separate conferences | Existing project clone + conference paper create | One project per paper | Student copies content into another project; no review or membership transfer. |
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
| Academic revision | `POST /ai/revisions`, `GET`/`DELETE /ai/revisions/{jobId}`, `GET /ai/revisions/{jobId}/events`, `POST /ai/revisions/regenerate`, `POST /ai/revisions/feedback` | Implemented by gateway and host revision service | FE: the Academic reviewer of Paper Review. Backend returns proposals for the writer to review and never edits the source. See [workflow](frontend-workflows.md#academic-revision). |
| Review, Guideline, Reference | Reserved `/research/review`, `/research/guideline`, `/research/references` | Not implemented | Calls local `mockResearchService` directly, not HTTP; Guideline reads PDF metadata only. |
| Removed research modules | Reserved `/research/plagiarism`, `/research/figures`; no report request | No active FE integration | **Đạo văn**, **Báo cáo**, **Hình** removed from navigation, overview and run-all; old components/reserved schemas may remain. |
| Conferences | `/conferences`, settings/member/invite-code and `/conferences/{id}/groups/*` routes | Implemented by project-service, routed by the gateway; OpenAPI operations pending | Real mode calls the gateway. Advisors create conferences and groups; students join by conference or group link. See [conference contract](frontend-workflows.md#conference-review-workflow). |
| Paper review | `/conferences/{conferenceId}/papers`, `/papers/*` | Implemented by project-service; PDFs and comment images in MinIO; OpenAPI operations pending | Project attachment, PDF versions, pinned comments/images, decisions and completion. |
| Notifications | `GET /notifications`, `POST /notifications/read` | Implemented by project-service (in-app only, no e-mail) | Bell polls every 30 seconds and on focus; recipient-specific read state. |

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
  Otherwise every `clientApi` request, conferences included, uses the gateway.
- Review, Guideline and Reference call local mock functions independently of
  transport mode. Their retained UI must still be connected to research HTTP APIs.
- Axios unwraps `response.data` once. Profile/AI retain `{ success, message, data }`;
  project/conference/paper/notification operations return their typed bodies directly.
- [frontend-workflows.md](frontend-workflows.md) records the conference DTOs,
  academic roles and workflow rules. Add the conference, paper and notification
  operations to OpenAPI before client generation.
- Implement collaboration-service before configuring the realtime URL.
- Conference errors use `ErrorResponse` with the codes in
  [error-codes.md](error-codes.md#conference-codes).
