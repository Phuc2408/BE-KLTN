# Repository structure

Status: Current implementation  
Last updated: 2026-11-03

## Scope today

This repository currently contains five runnable application services. They
communicate over HTTP through versioned contracts; no service reads another
service's database.

| Service | Runtime | Responsibility | Owned persistence |
|---|---|---|---|
| `api-gateway` | TypeScript / NestJS | Public `/api` boundary, JWT verification, rate limits, CORS, routing | None |
| `identity-service` | TypeScript / NestJS | Accounts, tokens, password reset, profiles, admin actions and audit log | PostgreSQL `identity_db` |
| `project-service` | TypeScript / NestJS | Projects, file tree, assets, sharing and invitations | PostgreSQL `project_db`, project-assets bucket |
| `compile-service` | Go | Asynchronous LaTeX compilation and PDF delivery | PostgreSQL `compile_db`, Redis Stream, compile-outputs bucket |
| `ai-service` | Python / FastAPI | RIVF text/file detection; future AI/research modules | Read-only model/calibration files; no database |

`collaboration-service` and `notification-service` are not present in this
repository. Other AI/research capabilities are reserved modules in `ai-service`
and answer `503 DEPENDENCY_UNAVAILABLE` until implemented. Password-reset and invitation URLs are returned only for
local development until notification delivery exists.

## Current tree

```text
BE-KLTN/
├── contracts/
│   ├── openapi.yaml                 # public API, including future-scope entries
│   ├── asyncapi.yaml                # future collaboration contract
│   ├── internal/project-service.yaml
│   ├── authorization.md
│   ├── endpoint-matrix.md
│   └── error-codes.md
├── database/local-init/
│   ├── postgres/
│   └── mongodb/
├── deploy/local/
│   ├── compose.yaml
│   ├── .env.example
│   └── README.md
├── docs/
│   ├── adr/
│   └── architecture/
├── services/
│   ├── api-gateway/
│   ├── identity-service/
│   ├── project-service/
│   ├── compile-service/
│   └── ai-service/
└── README.md
```

PostgreSQL, Redis, MinIO, MongoDB, and Mailpit are local infrastructure in
Compose. MongoDB and Mailpit are provisioned for future collaboration and email
delivery; the current application services do not depend on them to serve
their core flows.

## Local conventions

- Each service owns its manifest/lockfile, migrations, tests, Dockerfile,
  `.env.example`, and README.
- NestJS services use `controller → service → repository` within a module;
  see [ADR 0001](../adr/0001-flat-nestjs-module-layout.md). Every route
  declares request and response DTOs, one class per file in the module's
  `dto/` folder; see [ADR 0003](../adr/0003-request-response-dtos.md).
- `compile-service` uses a flat Go `internal` package layout; see
  [ADR 0002](../adr/0002-compile-service.md).
- `api-gateway` is the only browser entry point. Services are internal in
  Compose and MinIO is never exposed to the frontend for asset/PDF access.
- New service directories are added only when their implementation is added.
