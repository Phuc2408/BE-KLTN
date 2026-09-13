# 1. Flat NestJS module layout for TypeScript services

Status: Accepted
Date: 2026-09-13

## Context

`docs/architecture/repository-structure.md` originally prescribed a four-layer
layout inside every TypeScript module: `domain/`, `application/`,
`infrastructure/`, and `presentation/`, with a rule that the domain layer must
not import NestJS or TypeORM.

`identity-service` was built that way. In practice the layout cost more than it
returned on this project:

- A single feature was spread across four directories, so reading one endpoint
  meant opening four files in four folders.
- `nest generate` produces none of it, so every file was hand-placed.
- The separate `domain/account.ts` interface duplicated `AccountOrmEntity`
  field for field, and both had to be edited together.

The team works in the conventional NestJS style and owns this codebase for a
thesis project, where onboarding speed and reviewability matter more than
framework independence.

## Decision

TypeScript services use the conventional NestJS layout: one directory per
module, holding its own `*.module.ts`, `*.controller.ts`, `*.service.ts`, and
`*.repository.ts`, with `dto/`, `guards/`, and `decorators/` subfolders as
needed.

`identity-service` is therefore split into three modules:

| Module | Owns |
|---|---|
| `auth` | credentials, access tokens, refresh sessions, password reset; exports `AccessTokenGuard` and `TokenService` |
| `users` | current-user profile |
| `admin` | administrator account controls and the audit log |

Two rules are kept from the previous layout because they paid for themselves:

1. **Database access stays in a `*.repository.ts` class**, separate from the
   service. Services hold business rules; repositories hold SQL and
   transactions. This keeps the refresh-rotation and ban transactions out of
   the services, and lets the service unit tests run with a fake repository
   instead of a live Postgres.
2. **TypeORM entities are the shared account type.** The parallel domain
   interface is removed; services type against `AccountOrmEntity`.

## Consequences

- Services now depend on TypeORM entity types. Swapping the ORM would touch
  service signatures. Accepted: no such change is planned, and every service
  already owns its persistence outright.
- `libs/` must still not contain domain entities; repository rule 5 is
  unaffected.
- Rules 1-4 and 6-9 in `repository-structure.md` are unchanged. Only the
  intra-service directory layout changes.
- Go and Python service layouts in that document are unchanged.
