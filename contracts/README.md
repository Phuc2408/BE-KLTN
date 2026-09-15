# KLTN API contracts

This directory is the source of truth shared by the frontend, API gateway, and
backend services. Implementations must follow the contracts instead of copying
DTOs between repositories.

## Files

- `openapi.yaml`: public HTTP API consumed by the web application.
- `asyncapi.yaml`: realtime collaboration WebSocket contract (Yjs/Hocuspocus).
- `endpoint-matrix.md`: mapping from the current frontend calls to the target API.
- `authorization.md`: role/capability matrix and security invariants.
- `error-codes.md`: stable machine-readable error meanings used by the FE.

The HTTP server base URL remains `http://localhost:3000/api` so the current
frontend can migrate without changing its environment variables.

## Compatibility rules

1. Dates are ISO-8601 UTC strings.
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
