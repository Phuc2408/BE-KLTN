# Frontend workflow additions

Last updated: 2026-11-14

Checked against current FE service methods, types, UI and mock stores. Existing
HTTP schemas remain in `openapi.yaml`. Conference operations are served by project-service and described in OpenAPI.
Local and FTISU identities share the published FTISU role vocabulary. Paths are
relative to `/api`; body shapes are after Axios unwraps the HTTP response once.

## Source files

- `FE-KLTN/src/lib/mock/adapter.ts`: mock-mode routing.
- `BE-KLTN/services/project-service/src/modules/conferences/`: conference backend.
- `FE-KLTN/src/types/base.type.ts`, `src/lib/permissions.ts`: profile/permissions.
- `FE-KLTN/src/features/projects/services/project-import.service.ts`: ZIP import.
- `FE-KLTN/src/features/conferences/services/conference.service.ts`: HTTP calls.
- `FE-KLTN/src/features/conferences/types/conference.type.ts`: complete DTOs.
- `FE-KLTN/src/lib/mock/conference-store.ts`: workflow/state checks.
- `FE-KLTN/src/features/research/components/ResearchAssistantPanel.tsx`: active modules.

## Profile and academic roles

`GET /users/profile` keeps `{ success, message, data }`. FE profile:

```ts
interface User {
  id: string;
  first_name: string;
  last_name: string;
  email: string;
  role: 'user' | 'admin';
  academicRole?: 'student' | 'advisor';
  roles?: ('Admin' | 'Staff' | 'Lecturer' | 'Student')[];
  full_name?: string | null;
  authProvider?: 'local' | 'ftisu';
}
```

Conference creation and management require `role === 'admin'`. Review requires
`academicRole === 'advisor'` plus a current conference assignment. Staff is not
implied to be a Student. Name updates still use
`PATCH /users/profile` with `firstName`/`lastName` for local accounts; FTISU profiles are managed by LMS. The FE has no self-service
academic-role assignment. The backend must own that assignment.

| Demo account | Password | Mock role |
|---|---|---|
| `thay@uit.edu.vn` | `123` | `user`, academic `advisor` |
| `sv1@gm.uit.edu.vn` | `123` | `user`, academic `student` |
| `sv2@gm.uit.edu.vn` | `123` | `user`, academic `student` |
| `admin@ftisu.vn` | `123` | `admin` |

These are browser fixtures, not production accounts/rules. Mock login accepts
any non-empty password. Other ordinary mock accounts default to students,
regardless of email domain; existing sessions rehydrate their academic role.

## Project creation and ZIP import

The desktop/mobile **Tạo dự án** menu offers **Dự án trống** and **Nhập từ tệp ZIP**.
The central empty-state create button is removed. Blank creation sends
`POST /projects` with `{ name: "Tài liệu chưa đặt tên" }` and opens its editor.

ZIP import orchestrates existing endpoints; it does not call a new import route:

1. Validate/extract before any project mutation; derive its title from ZIP filename.
2. `POST /projects`, read detail/tree, remove generated starter children of the root.
3. Recreate folders/text files with `POST /projects/{projectId}/nodes`.
4. Save text using `PATCH /projects/{projectId}/files/{nodeId}` with `{ content }`.
   Upload binary files through multipart assets with `file` and `parentId`.
5. `PATCH /projects/{projectId}/main-entry` with `{ nodeId }`.
6. In mock mode confirm localStorage persistence, then open `/editor/{projectId}`.

Limits: 20 MiB compressed, 50 MiB declared extracted data, 500 accepted files;
at least one `.tex` required. The importer skips macOS metadata, rejects
absolute/traversal/duplicate/conflicting paths and removes one common outer
folder. Empty directories are not imported. Main selection prefers `.tex`
documents containing `\documentclass`, then root/nested `main.tex`, then the
first candidate. Text includes LaTeX/BibTeX/style/config files and SVG/EPS;
other files are uploaded as binary assets with bytes preserved.

Post-creation errors trigger `DELETE /projects/{projectId}`. If cleanup also
fails, the UI reports an incomplete project remains in the dashboard. Backend
per-file limits/quotas and authorization still apply. This multi-request import
is not an atomic backend transaction.

## Conference review workflow

All conference/group/paper/comment/notification operations are in `openapi.yaml`.
See [domain rules](../docs/architecture/conference-review.md) and the
[authorization matrix](authorization.md). Paths are relative to `/api`.

1. Admin creates a conference with settings, `memberEmails` and `reviewerEmails`.
   Admin creates groups, assigns students and shares join invitations.
2. Students attach a new or existing owner/editor project to their group using
   `POST /conferences/{conferenceId}/papers`. A project belongs to one paper.
3. Compile and send multipart `pdf,note?,pageCount?` to `/papers/{paperId}/versions`.
   Source ACL is checked independently. Failed submissions keep the current PDF.
4. Assigned lecturers review immutable versions. `POST .../review` sends
   `{versionId,decision:"approved"|"changes_requested",note?}`. FE sends the
   selected PDF ID and reloads after `PAPER_VERSION_STALE` (409).
5. Each reviewer has a visible current decision. Approval requires all current
   reviewers on the latest PDF. `PUT /conferences/{id}/reviewers` recalculates
   status, preserving votes/history. New PDF means a new independent round.
6. Lecturers and students post comments/replies using multipart fields
   `versionId,parentId?,page,x,y,text?,images?`. Reply must refer to the same
   paper/PDF and inherits its parent's pin. No mandatory resolved process.
7. A lecturer downloads FINAL, manually submits outside AIO, then clicks
   **Đã nộp**: `POST .../external-submissions {versionId}`. Download alone never
   invokes this endpoint. Confirmation is idempotent per approved PDF.
8. For another conference, the student copies source into another project.
   Existing clone API is available; review/group/vote/submission history is not
   copied, and the first conference is not automatically archived.

`Paper` includes `reviews`, `externalSubmissions`, versioned comments and event
history. `completed` means manual external confirmation. Legacy download events
are labelled `legacy_downloaded`; migrations do not invent a submission fact.
A new PDF after a confirmed submission keeps the old fact and requires new votes.

## Authentication workflow

FE reads `/auth/config` and uses the canonical `/v1/auth/*` snake_case contract.
New local sign-in establishes an opaque HttpOnly cookie; only a provider hint
is persisted. FTISU uses OAuth Code+PKCE through the BFF. Concurrent refresh is
serialized; canonical errors preserve `error.code/message/fields`.

Profile supports local password change and explicit FTISU linking. Linking
proves both identities, preserves the AIO UUID/projects and revokes local
sessions. The FTISU subject remains opaque in provider User data. Link users
before enabling primary FTISU; see [rollout instructions](../docs/integrations/auth-contract.md).

## Active Research Assistant scope

Navigation: **Tổng quan · Review · AI · Guideline · Reference**. **Đạo văn**,
**Báo cáo**, **Hình** are removed from navigation, overview and run-all. Old
components/mock definitions/reserved OpenAPI operations remain disconnected.

| Module | Current FE execution | Remaining backend integration |
|---|---|---|
| Overview | Aggregates 4 checks; runs Review/AI/Reference and optionally selected Guideline, then returns to Overview | No new overview/report endpoint |
| Review | Direct `mockResearchService.review(source)` for grammar, academic style, structure | Reserved `POST /research/review` |
| AI | `POST /ai/detect` or multipart `POST /ai/detect-file` via gateway in real mode | FE real mode calls the gateway for text/LaTeX and TXT/PDF; UI renders RIVF branches and normalized-text UTF-16 offsets. Full mock mode remains explicitly labeled. |
| Guideline | Direct mock with source and selected PDF/preset `{ name, size, type }`; metadata only | Real multipart upload/content extraction via reserved `POST /research/guideline` |
| Reference | Direct `mockResearchService.references(source)` using citations/bibitems in the open file | Reserved `POST /research/references`, real metadata/DOI checks |

Analysis reads the open file, not the whole project. AI also supports selection
scanning: `{ text, sourceFormat?: "text" | "latex", projectId?, nodeId? }` →
`{ success, message, data: AiDetectionResult }`. LaTeX extraction never reads
input/include files. TXT/PDF upload sends a real file, scoped to the project
without claiming it is the editor node. Real mode never silently falls back to mock.
The implemented BE response is now `estimation`, `decision`, `units`, warnings and
normalized `text`; it does not provide the mock `overallScore/sentences` or rewrite
suggestions. FE renders the normalized text itself; source edits mark results
stale, and changing the active file cancels/discards an outstanding scan.
Current active Research Assistant issues no plagiarism/report/figure request.

## Academic revision

Backend routes are implemented, and the FE's Paper Review uses them for its Academic
reviewer (`src/features/research`). A job can take minutes, so the flow is asynchronous:

1. `POST /ai/revisions` with `{ text }` answers `202` at once with the job `id` and
   its `sentences`, each with UTF-16 `start`/`end` offsets into the submitted text.
2. Read `GET /ai/revisions/{jobId}/events` with `fetch`, because `EventSource` cannot
   send the `Authorization` header, or poll `GET /ai/revisions/{jobId}`. Each `result`
   event carries one sentence; sentences most worth revising arrive first, not in
   document order. After a dropped connection, reconnect with `Last-Event-ID`.
3. `DELETE /ai/revisions/{jobId}` cancels the sentences not yet started.
4. `POST /ai/revisions/regenerate` with `{ text, paragraph, avoid }` when the writer asks
   for another suggestion; `avoid` lists the suggestions already shown. It answers at once
   with `status: proposed` and a new verified `proposal`, or `no_alternative`.
5. `POST /ai/revisions/feedback` with `proposal_id` and `action` when the writer
   accepts, rejects or edits a proposal.

| `status` | Show |
|---|---|
| `proposed` | `proposal` and `diff` for the writer to decide, with `checks.warnings` |
| `unchanged`, `rejected`, `skipped` | Nothing |
| `error` | Sentence unchanged; may offer a retry |

- **Send prose, not LaTeX source.** The service does not parse LaTeX. Given raw source
  in a local test, it split a sentence inside `$...$`, joined a `\section` heading to
  the next sentence, and returned proposals without that heading or a `$`, so applying
  them would damage the document. The FE sends only prose paragraphs, each a verbatim
  slice of the source (`src/features/research/utils/latexProse.ts`: no preamble, headings,
  display math, figures, tables or comments), maps every sentence back by its offsets,
  drops sentences or proposals with unbalanced `$` or braces, and trims the line break a
  sentence may carry before replacing it. Inline math, `\cite` and `\ref` stay: the
  service masks them and restores them unchanged.
- **Never apply a proposal automatically.** Blind evaluation still found about 2-4
  harmful proposals per 100 sentences, so the writer must approve each one.
- **`p_revise` is for ordering only.** It is not a safety signal.
- The job `id` is opaque and valid only for the user who created it. Do not parse it.
- Jobs do not survive a service restart: treat `404 AI_REVISION_NOT_FOUND` on a known
  job as lost and offer to run it again.
