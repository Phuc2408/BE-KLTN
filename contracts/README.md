# KLTN API contracts

This directory is the source of truth shared by the frontend, API gateway, and
backend services. Implementations must follow the contracts instead of copying
DTOs between repositories.

FE implementation review: 2026-10-30. The FE has completed the canonical
project/file/compile API migration and added ZIP import, conference PDF review,
academic-role checks and notifications. A working FE mock does not imply a
backend operation is implemented.

## Files

- `openapi.yaml`: public HTTP API consumed by the web application. It contains
  both the implemented five-service API and reserved future-scope operations.
- `asyncapi.yaml`: reserved realtime collaboration WebSocket contract; no
  collaboration service is implemented yet.
- `internal/project-service.yaml`: private compile/AI-to-project service API.
- `internal/identity-service.yaml`: private gateway-to-identity FTISU session resolution.
- `endpoint-matrix.md`: current FE calls, transport behavior, backend status
  and remaining integration work.
- `frontend-workflows.md`: FE workflow additions, including ZIP import,
  academic roles, conference/paper/notification DTOs and active research scope.
  Conference operations remain pending. FTISU-managed profiles now expose optional `academicRole`.
- `authorization.md`: role/capability matrix and security invariants.
- `error-codes.md`: stable machine-readable error meanings used by the FE.

The HTTP server base URL is `http://localhost:3000/api`; the frontend calls only
this gateway, never an internal service or MinIO directly. The internal AI service
implements `POST /ai/detect` and `POST /ai/detect-file`. Other research modules
remain reserved and return `503 DEPENDENCY_UNAVAILABLE`. Its real RIVF result
replaces the previously reserved mock-only detection DTO; the FE renders the
estimation, decision and HMM units directly. `/ai/revisions` is served by a separate
academic revision service behind the gateway, not by the detector.

In the current FE, only `/conferences`, `/papers` and `/notifications` are
intercepted by a browser mock outside full mock mode. Both AI detector routes
use the gateway in real mode; full mock mode returns clearly marked fixtures.
Review, Guideline and Reference call local mock functions directly. Conference
paths are not yet owned by the gateway or defined in OpenAPI. The active
Research Assistant excludes plagiarism, report and figure generation, although
their older components/reserved schemas remain in the repositories.

## Compatibility rules

FTISU OAuth/OIDC is available as an optional identity provider. See
[activation, session design and tests](../docs/integrations/ftisu.md).
FTISU sessions use an opaque HttpOnly cookie; the gateway translates it to an
internal bearer only after identity-service verifies the provider session.
Local bearer authentication continues to work. Provider tokens/client secrets
are never included in browser responses or local/session storage.

1. Timestamps are ISO-8601 UTC strings. The pending conference `deadline` field
   is a nullable calendar date (`YYYY-MM-DD`); its production timezone still
   needs to be defined explicitly.
2. IDs are opaque strings. Clients must not assume UUID or Mongo ObjectId.
3. Access tokens are short-lived Bearer JWTs. Refresh tokens rotate on every
   refresh and must be revoked on logout, password reset, account ban, or an
   administrator session-revocation action.
4. Every error uses `ErrorResponse`, including errors forwarded by internal
   microservices.
5. Authorization is checked in the gateway and again in the owning service.
   A collaboration token never grants REST API access.
6. The API gateway may answer any operation with `429 RATE_LIMITED` and a
   `Retry-After` header, `503 DEPENDENCY_UNAVAILABLE` when the owning service
   is unreachable or not deployed, or `404 ROUTE_NOT_FOUND` for a path no service
   owns. Operations list 429 only where a stricter quota applies.
7. Additive response fields are backward compatible. Removing/renaming fields,
   changing semantics, or making an optional field required needs a new API
   version.

## Validate locally

From this `contracts` directory:

```powershell
npm install
npm run validate
npm run lint
```

This performs an offline parse and reference check. A CI pipeline can additionally
run Redocly or Spectral for semantic linting and breaking-change detection.

## Generate clients and server types

The contract is intentionally generator-neutral. Recommended commands after the
new backend skeleton is created:

```powershell
npx openapi-typescript openapi.yaml -o ../../FE-KLTN/src/types/generated/api.ts
npx @openapitools/openapi-generator-cli generate -i openapi.yaml -g typescript-nestjs -o ../generated/http
```

Generated files should not replace domain models. They define transport types at
the gateway boundary; each service maps them to its own application commands and
domain entities.
