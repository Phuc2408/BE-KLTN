# Error code contract

Every non-2xx JSON response follows `ErrorResponse` in `openapi.yaml`. The FE
should branch on `code`, not localized `message` text.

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

## Frontend mock compatibility

FE implementation reviewed: 2026-10-30. The conference/paper/notification mock
currently returns `{ success: false, message }` on failure, without a stable
`code` or `requestId`. Store errors carry HTTP 403 for forbidden operations and
404 for missing resources; other thrown validation/state errors default to 400.
These are browser-mock behaviors, not additions to the stable backend code table.

When implementing those APIs, extend `ErrorResponse`/OpenAPI and define stable
codes for conference access, missing conference/paper/version/attachment,
deadline/page-limit violations, invalid workflow state and invalid invite code.
Do not present new code names as implemented until the schema and service agree.
Production validation must not trust client-provided PDF page counts.

ZIP extraction/validation errors occur locally before project creation and have
no HTTP status/code. Upload failures use existing project/file/asset errors.
The FE attempts to delete an incomplete project; if cleanup fails too, it reports
that the project remains available for deletion. Browser storage exhaustion in
mock mode is also a local error, not a gateway `UPLOAD_TOO_LARGE` response.

The current FE HTTP wrapper rejects the server's error body and its screens
mostly display `message`; comprehensive branching on backend `code` is still
integration work. Keep existing stable codes when replacing mock transports.
