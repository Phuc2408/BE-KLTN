# Frontend workflow additions

Last updated: 2026-11-12

Checked against current FE service methods, types, UI and mock stores. Existing
HTTP schemas remain in `openapi.yaml`. Conference operations below are served by
project-service but not yet described in OpenAPI. Optional `academicRole` is
supplied for FTISU-managed profiles and carried in the access token. Paths are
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
}
```

Conference creation requires `role === 'admin'` or `academicRole === 'advisor'`.
Missing academic roles have student permissions. Name updates still use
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

project-service implements the 32 operations below; the gateway routes
`/conferences`, `/papers` and `/notifications` to it. They are not yet in
`openapi.yaml`. FE DTO definitions are in
`src/features/conferences/types/conference.type.ts`; the backend mirrors them in
`src/modules/conferences/conference.types.ts`.

### Conference operations

| Method | Path | Request | Success body |
|---|---|---|---|
| GET | `/conferences` | — | `{ conferences: ConferenceSummary[] }` |
| POST | `/conferences` | `ConferenceSettingsInput` plus `memberEmails: string[]` | `Conference` (201) |
| GET | `/conferences/{conferenceId}` | — | `{ conference, groups, papers, ungroupedEmails, currentUserRole }` |
| PATCH | `/conferences/{conferenceId}` | `ConferenceSettingsInput` | `Conference` |
| DELETE | `/conferences/{conferenceId}` | — | `{}` |
| PUT | `/conferences/{conferenceId}/members` | `{ emails: string[] }` | `Conference` |
| POST | `/conferences/{conferenceId}/invite-code` | — | `Conference` with new code |
| GET | `/conferences/invites/{code}` | — | `ConferenceInvite` |
| POST | `/conferences/invites/{code}/join` | — | `{ conferenceId }` |
| POST | `/conferences/{conferenceId}/papers` | `{ projectId, title }` | `Paper` (201) |

`ConferenceSettingsInput`:

```ts
{
  name: string;
  description: string;
  website: string;
  deadline: string | null; // calendar date YYYY-MM-DD, not a timestamp
  maxPages: number | null;
  templateId: string;
  templateName: string;
  templateContent: string;
}
```

`Conference` adds `id`, nullable `inviteCode`, `advisor: ConferencePerson`,
`memberEmails: string[]` and `createdAt`. `ConferencePerson` is `{ id, name, email }`.
`ConferenceSummary` adds `paperCount`, `pendingCount`, `approvedCount` and
`currentUserRole: 'advisor' | 'student'`; the counts cover the papers the caller
can see.

The creator is the conference advisor while their account may still create
conferences (see [authorization](authorization.md#conference-academic-role-extension)).
Everyone else in it is a `student`, known by email so they can be added before
they have an account. Students receive `inviteCode: null`. Only the advisor
manages settings, members and codes, or deletes the conference. Regeneration
invalidates the previous code. `PUT .../members` replaces the list; emails are
trimmed, lowercased and deduplicated, and a removed student leaves their group.
Deleting a conference removes its groups, papers, versions, comments and their
stored files; the LaTeX projects stay.

`ConferenceInvite` is `{ conferenceId, name, advisorName, deadline, alreadyMember, groupName }`.
A code is the conference's or one of its groups'; `groupName` is set for a group
code, and joining through it also puts the caller in that group. The join page
requires sign-in. These codes are independent of project-sharing invitation tokens.

Creating a project from `templateContent` uses normal project creation and
replaces/creates `main.tex`. It adds no new template endpoint and does not itself
grant project membership to the conference advisor.

### Group operations

| Method | Path | Request | Success body |
|---|---|---|---|
| POST | `/conferences/{conferenceId}/groups` | `{ name }` | `ConferenceGroup` (201) |
| PATCH | `/conferences/{conferenceId}/groups/{groupId}` | `{ name }` | `ConferenceGroup` |
| DELETE | `/conferences/{conferenceId}/groups/{groupId}` | — | `{}` |
| POST | `/conferences/{conferenceId}/groups/{groupId}/invite-code` | — | `ConferenceGroup` with new code |
| POST | `/conferences/{conferenceId}/groups/{groupId}/members` | `{ emails: string[] }` | `ConferenceGroup` |
| DELETE | `/conferences/{conferenceId}/groups/{groupId}/members/{email}` | — | `ConferenceGroup` |
| POST | `/conferences/{conferenceId}/groups/{groupId}/remind` | `{ note? }` | `{ notified: number }` |

`ConferenceGroup` is `{ id, conferenceId, name, memberEmails, inviteCode, createdAt }`;
only the advisor receives `inviteCode`. A student is in at most one group per
conference. The advisor creates empty groups; a student without a group may
create one and is put in it. Group names are unique per conference, ignoring case.
The advisor or a member renames a group or adds people; someone not yet in the
conference joins it on the way, and someone in another group is refused. The
advisor removes anyone from a group, a student only themselves. Only the advisor
deletes a group, and only once it has no papers, regenerates its code, or sends a
reminder. The advisor sees every group; a student only their own.

### Paper, version and comment operations

| Method | Path | Request | Success body |
|---|---|---|---|
| GET | `/papers/links` | — | `{ links: PaperLink[] }` |
| GET | `/papers/by-project/{projectId}` | — | `{ conference, paper, currentUserRole }`, all nullable |
| GET | `/papers/{paperId}` | — | `{ conference, paper, currentUserRole }` |
| PATCH | `/papers/{paperId}` | `{ title }` | `Paper` |
| DELETE | `/papers/{paperId}` | — | `{}` |
| POST | `/papers/{paperId}/versions` | Multipart `pdf: File`, `note`, optional `pageCount` | Updated `Paper` (201) |
| GET | `/papers/{paperId}/versions/{versionId}/pdf` | — | PDF bytes/Blob |
| POST | `/papers/{paperId}/comments` | Multipart fields below, repeated `images` | `PaperComment` (201) |
| GET | `/papers/{paperId}/attachments/{attachmentId}` | — | Image bytes/Blob |
| PATCH | `/papers/{paperId}/comments/{commentId}` | `{ resolved: boolean }` | Updated `PaperComment` |
| DELETE | `/papers/{paperId}/comments/{commentId}` | — | `{}` |
| POST | `/papers/{paperId}/review` | `{ decision: 'changes_requested' \| 'approved', note }` | Updated `Paper` |
| POST | `/papers/{paperId}/complete` | — | Updated `Paper` |

A student adds a paper from a project they own or edit; it belongs to their
group, so creating one requires a group. A project is at most one paper.
`PaperLink` is `{ projectId, paperId, paperTitle, status, conferenceId,
conferenceName, groupName }` for every paper the caller can see. Members rename
the paper. Removing a paper keeps its project; the group may remove it until it
is approved, the advisor at any time. Deleting the project removes its paper.

`Paper` includes `id`, `conferenceId`, `groupId`, `projectId`, `title`,
`groupName`, `memberEmails` (the group's), `status`, `versions`, `comments`,
`history`, nullable `approvedVersionId`, `createdAt`, `updatedAt`.

`PaperVersion` includes `id`, increasing `number`, `fileName`, `size`, nullable
`pageCount`, `note`, `submittedAt`, `submittedBy: ConferencePerson`. PDF bytes
are fetched separately and are not embedded in the paper JSON. PDFs are at most
25 MiB and must start with `%PDF-`. The server counts pages itself and uses the
client's `pageCount` only for a PDF it cannot read.

Comment fields: `versionId`, `page`, `x`, `y`, `text`, repeated multipart
`images` (not a JSON image array). FormData scalar fields are strings.
`page` is 1-based; `x`, `y` are fractions in `[0, 1]`. Non-empty text or an
image is required; at most 4 images of 5 MiB each, PNG, JPEG, GIF or WebP only
(no SVG, which can carry script).

`PaperComment` adds `id`, `attachments`, `author`, `authorRole`, `createdAt`,
`resolved` to the version/pin/text fields. Attachments are `{ id, name, mimeType, size }`.
Visible participants can comment/resolve; only the author deletes a comment,
which also removes its stored images. PDFs and images are served with
`Content-Disposition: attachment`; the app reads them as blobs.

### States and access

```text
draft → submitted → changes_requested → submitted → approved → completed
```

- A group member's submission appends a version, sets `submitted` and clears
  any approval. It is allowed in every state but `completed`.
- Decisions answer the latest version of a `submitted` paper. Only the conference
  advisor approves, requests changes or completes a paper. Completion requires
  approval and is idempotent; it is a separate POST after final download, not a
  side effect of GET.
- Students see their group's papers; the advisor sees conference papers.
  Admin role does not grant access to other advisors' conferences.
- Late and over-limit versions are refused. `deadline: null` and `maxPages: null`
  remove the respective constraints. Submissions close at the end of the
  deadline day in Vietnam time (UTC+07:00).
- History: `{ id, type, at, by, note, versionNumber }`; types are `created`,
  `submitted`, `changes_requested`, `approved`, `completed`.

### Notifications

| Method | Path | Request | Success body |
|---|---|---|---|
| GET | `/notifications` | — | `{ notifications: AppNotification[] }` |
| POST | `/notifications/read` | `{ ids?: string[] }`; omit IDs to mark all | `{}` |

`AppNotification` is `{ id, title, body, href, createdAt, read }`. Notifications
are addressed by email and cover invitations and joining, group changes,
reminders, new papers, submissions, decisions, completion and removal. A caller
reads and marks only their own. The bell polls every 30 seconds and on window
focus. They are in-app only; no email is sent.

### Remaining work

- Add the conference, group, paper and notification operations and DTOs to
  OpenAPI before client generation.
- Email delivery for notifications.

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
