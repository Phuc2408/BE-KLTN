# 3. Request and response DTOs for every NestJS route

Status: Accepted
Date: 2026-11-09

## Context

[ADR 0001](0001-flat-nestjs-module-layout.md) set the conventional NestJS
module layout, but left DTOs to each module. By November 2026 the two NestJS
services had drifted apart:

- Request DTOs existed for most bodies, but the FTISU routes accepted
  `Record<string, unknown>` and validated by hand, and the internal session
  resolve body was an inline type that `ValidationPipe` skipped entirely.
- No route had a response DTO. Every controller returned `Promise<unknown>`, so
  the compiler could not catch a response drifting from
  `contracts/openapi.yaml`.
- `project-service` kept five features (projects, files, sharing, internal,
  health) in one module and one flat directory, against ADR 0001.

## Decision

Every route in `identity-service` and `project-service` declares the DTOs of
its contract operation:

1. **One class per file** in the module's `dto/` folder, named after the
   contract schema plus `Dto`: `RegisterRequest` is `RegisterRequestDto` in
   `dto/register-request.dto.ts`. Query DTOs end in `QueryDto`.
2. **Request DTOs** are classes validated by the global `ValidationPipe`
   (`whitelist`, `forbidNonWhitelisted`, `transform`). Every JSON body and every
   query has one. Path parameters stay `@Param('id') id: string`: a malformed
   id is answered like an unknown one (404), which `ParseUUIDPipe` (400) would
   change.
3. **Response DTOs** are plain classes with no decorators; controllers and
   services declare them as return types. Shapes used by several routes live in
   `shared/dto/` (`MessageResponseDto`, and `EmptyResponseDto` as
   `Record<string, never>` so a stray field still fails to compile).
4. **No response DTO** where the route returns no JSON: 204 responses,
   redirects, and file downloads.
5. **Mapping stays in the service**, which builds the response DTO from entities
   or rows. There are no mapper files and no `ClassSerializerInterceptor`: an
   explicit mapping lists every exposed field, so a new entity column (such as a
   password hash) never leaks by default.
6. Types that DTOs share with repositories live in the module's `interfaces/`
   folder (for example `projects/interfaces/project.interface.ts`) or on the
   TypeORM entity, not in a DTO file.

One exception: `GET /auth/ftisu/callback` types its query with an interface
instead of a validated class. FTISU may append parameters this service does not
know, and the route must always redirect back to the frontend rather than
answer 400; `FtisuService.callback` checks each value itself.

`project-service` is split into `projects`, `files`, `sharing`, `internal` and
`health` modules. `ProjectsModule` exports `ProjectsService` (for `requireRole`),
`ProjectsRepository` and `AssetStorage`; `FilesModule` exports `FilesRepository`
for the internal compile API.

## Consequences

- Wire formats are unchanged. The response envelopes still differ between
  operations (`{ success, message, data }` for profiles, bare objects for
  projects) because the frontend consumes them; changing them needs a new API
  version under the contract rules.
- FTISU bodies are now validated before the handler runs. A malformed body is
  answered `400 VALIDATION_FAILED` with field details instead of the previous
  Vietnamese message, and before the browser-origin check. Password
  confirmation is still compared in the service.
- `api-gateway` has no DTOs: it streams bodies to the owning service without
  parsing them.
- About 65 small DTO files. New routes add their DTOs in the same commit.
