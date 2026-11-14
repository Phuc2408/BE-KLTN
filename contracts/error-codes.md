# Error code contract

Application APIs use `ErrorResponse`. Canonical `/v1/auth/*` uses FTISU
`{success:false,error:{code,message,fields?}}`; the FE normalizes both. Branch
on the stable code, not localized message text.

| HTTP | Code | Meaning |
|---:|---|---|
| 400 | `VALIDATION_FAILED` | Request body, query, path, or upload is invalid. |
| 401 | `AUTH_INVALID_CREDENTIALS` | Email/password is incorrect. |
| 401 | `AUTH_ACCESS_TOKEN_INVALID` | Access token is missing, expired, or invalid. |
| 401 | `AUTH_REFRESH_TOKEN_INVALID` | Refresh token is expired, revoked, or invalid. |
| 401 | `AUTH_REFRESH_TOKEN_REUSED` | A rotated refresh token was reused; revoke the token family. |
| 403 | `PROJECT_FORBIDDEN` | Current user lacks the required project role. |
| 403 | `ADMIN_REQUIRED` | Current user is not an active administrator. |
| 403 | `INVITATION_EMAIL_MISMATCH` | Signed-in account's email differs from the invited email. |
| 404 | `USER_NOT_FOUND` | Requested account does not exist. |
| 404 | `PROJECT_NOT_FOUND` | Project is absent or intentionally hidden from the caller. |
| 404 | `NODE_NOT_FOUND` | File/folder/asset does not exist in the scoped project. |
| 404 | `MEMBER_NOT_FOUND` | Member is not part of the scoped project. |
| 404 | `INVITATION_NOT_FOUND` | Invitation token or invitation ID is unknown. |
| 404 | `COMPILE_JOB_NOT_FOUND` | Compile job is unknown in the scoped project. |
| 404 | `AI_REVISION_NOT_FOUND` | Revision job is unknown, expired, lost to a service restart, or belongs to another user. |
| 404 | `ROUTE_NOT_FOUND` | Gateway only: no service owns the requested path. |
| 409 | `EMAIL_ALREADY_EXISTS` | Registration email is already registered. |
| 409 | `ACCOUNT_STATE_CONFLICT` | Account status change is not allowed, e.g. an administrator banning themselves. |
| 409 | `NODE_NAME_CONFLICT` | A sibling already uses the requested name. |
| 409 | `PROJECT_STATE_CONFLICT` | Operation is invalid for archived/trashed/deleted project state, e.g. editing content before restoring. |
| 409 | `FILE_REVISION_CONFLICT` | `baseRevision` is older than canonical content. |
| 409 | `INVITATION_ALREADY_RESOLVED` | Invitation was already accepted/declined/revoked. |
| 409 | `MEMBER_ALREADY_EXISTS` | Invitee is already a project member. |
| 409 | `MEMBER_STATE_CONFLICT` | Membership change is not allowed, e.g. demoting or removing the owner. |
| 410 | `PASSWORD_RESET_EXPIRED` | Reset token is expired or was already consumed. |
| 410 | `INVITATION_EXPIRED` | Invitation has expired. |
| 413 | `UPLOAD_TOO_LARGE` | Asset, guideline file, or request body exceeds the configured limit. |
| 422 | `INVALID_MAIN_ENTRY` | Selected node is not a compilable `.tex` file in the project. |
| 422 | `AI_TEXT_LENGTH_INVALID` | Too few/many detector units, or no extractable text; scanned PDFs require OCR. |
| 423 | `ACCOUNT_BANNED` | Account is banned, optionally until a supplied time. |
| 429 | `RATE_LIMITED` | Caller exceeded endpoint quota; honor `Retry-After`. |
| 429 | `AI_BUSY` | This detector instance is already analyzing a document; retry after one second. |
| 429 | `AI_REVISION_BUSY` | The revision service has too many active jobs; honor `Retry-After`. |
| 500 | `INTERNAL_ERROR` | Unexpected error; include `requestId`, never internal stack details. |
| 503 | `DEPENDENCY_UNAVAILABLE` | A backend service, or a compile, AI, storage, or realtime dependency, is unavailable or not deployed. |

`details` may contain structured field errors or safe metadata. It must never
contain passwords, bearer/refresh/reset/invitation tokens, database errors,
stack traces, filesystem paths, or cloud credentials.

## Conference codes

project-service returns these codes for the conference, paper and notification
routes. Their `message` is Vietnamese and shown to the user as is. Add them to
OpenAPI together with the conference operations.

| HTTP | Code | Meaning |
|---:|---|---|
| 400 | `VALIDATION_FAILED` | Invalid settings, deadline, page limit, group name, comment or image type, or a missing PDF. |
| 403 | `CONFERENCE_FORBIDDEN` | Caller is outside the conference or group, sees another group's paper, or lacks the advisor/student/author role, or project edit rights, for the operation. |
| 404 | `CONFERENCE_NOT_FOUND` | Conference ID is unknown or not a UUID. |
| 404 | `GROUP_NOT_FOUND` | Group is unknown in the scoped conference. |
| 404 | `PAPER_NOT_FOUND` | Paper is unknown. |
| 404 | `VERSION_NOT_FOUND` | Version, or its stored PDF, is unknown for the paper. |
| 404 | `COMMENT_NOT_FOUND` | Comment is unknown for the paper. |
| 404 | `ATTACHMENT_NOT_FOUND` | Comment image, or its stored bytes, is unknown for the paper. |
| 404 | `INVITE_NOT_FOUND` | Join code is unknown or was regenerated. |
| 409 | `ALREADY_IN_GROUP` | The student, or someone being added, is already in a group of the conference. |
| 409 | `GROUP_NAME_TAKEN` | Another group of the conference has that name, ignoring case. |
| 409 | `GROUP_HAS_PAPERS` | A group with papers cannot be deleted. |
| 409 | `NO_GROUP` | A student needs a group before adding a paper. |
| 409 | `PROJECT_ALREADY_PAPER` | The project is already a paper. |
| 409 | `PAPER_STATE_CONFLICT` | Review without a submitted version, completion before approval, or a version after completion. |
| 409 | `DEADLINE_PASSED` | The conference deadline has passed. |
| 413 | `UPLOAD_TOO_LARGE` | A PDF over 25 MiB or an image over 5 MiB. |
| 422 | `INVALID_PDF` | The uploaded file is not a PDF. |
| 422 | `PAGE_LIMIT_EXCEEDED` | The PDF has more pages than the conference allows. |

The FE mock (`NEXT_PUBLIC_USE_MOCK=true`) still returns `{ success: false, message }`
without these codes: 403 for forbidden operations, 404 for missing resources and
400 otherwise.

ZIP extraction/validation errors occur locally before project creation and have
no HTTP status/code. Upload failures use existing project/file/asset errors.
The FE attempts to delete an incomplete project; if cleanup fails too, it reports
that the project remains available for deletion. Browser storage exhaustion in
mock mode is also a local error, not a gateway `UPLOAD_TOO_LARGE` response.

The current FE HTTP wrapper rejects the server's error body and its screens
mostly display `message`; comprehensive branching on backend `code` is still
integration work. Keep existing stable codes when replacing mock transports.

## Canonical authentication and versioned review

| HTTP | Code | Meaning |
|---:|---|---|
| 400 | `INVALID_GRANT` | Refresh invalid/expired/reused; reuse revokes the family. |
| 400 | `VALIDATION_ERROR` | Canonical auth field/password/reset validation. |
| 401 | `INVALID_CREDENTIALS`, `INVALID_CLIENT`, `INVALID_TOKEN` | Canonical local credentials/client/token rejected. |
| 403 | `UNAUTHORIZED_CLIENT`, `LOCAL_AUTH_DISABLED` | Client capability or primary-provider policy. |
| 403 | `ACCOUNT_INACTIVE` | Canonical auth account ban/inactivity. |
| 409 | `CONFLICT` | Canonical registration email/student code already exists. |
| 409 | `FTISU_ACCOUNT_LINK_REQUIRED` | No email-only merge; sign into local account and explicitly link, or resolve an existing identity conflict. |
| 409 | `FTISU_LINK_EMAIL_MISMATCH` | Linking requires matching verified email and proof of both accounts. |
| 409 | `PAPER_VERSION_STALE` | A newer PDF exists or explicit PDF is not currently approved for submission. Reload and review the current PDF. |
| 503 | `TEMPORARILY_UNAVAILABLE` | Canonical auth dependency/configuration unavailable. |

`PAPER_VERSION_STALE` never means retry approval automatically on the new PDF.
