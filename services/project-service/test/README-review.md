# Isolated auth/review integration

Run from repository root with Node.js and Docker. This uses a dedicated PostgreSQL
container, real migrations/Nest HTTP services and a loopback ES256 OIDC fixture.
It does not connect to the existing application databases or real FTISU.
PDF bytes use an in-memory storage override; actual MinIO/compile/AI are outside
this test. Identity unit tests separately exercise SMTP delivery on loopback.

```powershell
rtk proxy docker run --rm -d --name aio-review-integration-pg --label kltn.task=review-integration --memory=384m --cpus=1 -e POSTGRES_USER=aio_contract_test -e POSTGRES_PASSWORD=local-ephemeral-test-only -e POSTGRES_DB=aio_contract_control -p 127.0.0.1:15432:5432 postgres:17.11-alpine3.24
rtk proxy docker exec aio-review-integration-pg pg_isready -U aio_contract_test -d aio_contract_control
rtk proxy npm --prefix services/identity-service ci --ignore-scripts
rtk proxy npm --prefix services/project-service ci --ignore-scripts
rtk proxy npm --prefix services/api-gateway ci --ignore-scripts
rtk proxy npm --prefix services/identity-service run build
rtk proxy npm --prefix services/project-service run build
rtk proxy npm --prefix services/api-gateway run build
rtk proxy npm --prefix services/project-service run test:review
```

Wait until pg_isready succeeds before running the test. Credentials above are
for this disposable test container only. `REVIEW_TEST_PG_PORT` can override 15432.
The script creates four uniquely named temporary databases and drops exactly
those databases in finally. It also closes its temporary HTTP/OIDC services.

Afterward, inspect the named container label and remove that test container:

```powershell
rtk proxy docker inspect --format '{{.Config.Labels}}' aio-review-integration-pg
rtk proxy docker rm -f aio-review-integration-pg
```

Checks include fresh and existing-data upgrades, stable UUID/hash/PDF, ES256,
HttpOnly local sessions, refresh reuse, reset delivery/one-use, Admin management,
current-reviewer unanimity, concurrent votes/uploads, stale PDF rejection,
one paper per group (including simultaneous requests by groupmates), lecturer-only
top-level annotations with student replies and rejection of forged reply parents,
student replies, explicit/idempotent external submission, separate conference
projects, no source ACL escalation, PKCE linking without email-only merge,
rejected stale proof/subject takeover, concurrent FTISU refresh, and primary
FTISU switch retaining both projects.

Text-selection checks persist the quote/normalized rectangles through PostgreSQL,
reload them through HTTP, reject rectangles outside the PDF, and retain legacy
point comments/student replies. Legacy-upgrade fixtures stay before identity004
and project008 even as later migrations (including selection009) are added.

Whole-paper feedback uses the same `POST /papers/:paperId/comments` endpoint with
`scope=paper`, `versionId`, `text` and optional images; it needs no page or pin.
The returned `page`, `x`, `y` and `selection` are null. Replies use `parentId`
and inherit the parent's anchor. Posting feedback preserves review decisions,
including approval; only assigned lecturers may start a discussion. Existing
page annotations keep their API. Migration 011 reuses `paper_comments`, preserves
existing rows, and refuses rollback if that would discard whole-paper feedback.
