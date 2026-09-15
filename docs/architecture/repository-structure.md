# Polyglot repository structure

Status: Accepted  
Last updated: 2026-09-13

## Decision

The backend uses a polyglot monorepo organized by business service, not by
programming language. Each service owns its source code, dependencies, tests,
database migrations, configuration, and Dockerfile.

The approved top-level structure is:

```text
BE-KLTN/
├── contracts/
│   ├── openapi.yaml
│   ├── asyncapi.yaml
│   ├── internal/            # service-to-service OpenAPI, never routed by the gateway
│   ├── protobuf/
│   │   ├── identity/v1/
│   │   ├── project/v1/
│   │   └── compile/v1/
│   ├── events/
│   │   ├── identity/
│   │   ├── project/
│   │   ├── compile/
│   │   └── notification/
│   ├── authorization.md
│   ├── endpoint-matrix.md
│   └── error-codes.md
│
├── services/
│   ├── api-gateway/
│   ├── identity-service/
│   ├── project-service/
│   ├── collaboration-service/
│   ├── compile-service/
│   ├── ai-research-service/
│   └── notification-service/
│
├── libs/
│   ├── typescript/
│   │   ├── observability/
│   │   ├── messaging/
│   │   └── testing/
│   ├── go/
│   │   ├── observability/
│   │   └── messaging/
│   └── python/
│       ├── observability/
│       └── messaging/
│
├── deploy/
│   ├── local/
│   │   ├── compose.yaml
│   │   ├── compose.infrastructure.yaml
│   │   └── env/
│   ├── kubernetes/
│   │   ├── base/
│   │   └── overlays/
│   │       ├── development/
│   │       ├── staging/
│   │       └── production/
│   ├── helm/
│   └── terraform/
│
├── database/
│   └── local-init/
│       ├── postgres/
│       └── mongodb/
│
├── tests/
│   ├── contract/
│   ├── integration/
│   ├── e2e/
│   ├── performance/
│   └── fixtures/
│
├── tools/
│   ├── contract-generation/
│   ├── database/
│   ├── development/
│   └── ci/
│
├── docs/
│   ├── architecture/
│   ├── adr/
│   ├── diagrams/
│   ├── runbooks/
│   └── security/
│
├── .github/
│   ├── workflows/
│   └── CODEOWNERS
├── go.work
├── .env.example
├── .gitignore
└── README.md
```

Folders should be created when their first real artifact is added. Do not add
empty placeholder directories merely to make the filesystem match this diagram.

## Initial service boundaries

| Service | Language/runtime | Responsibility | Owned persistence |
|---|---|---|---|
| `api-gateway` | TypeScript, NestJS | Public HTTP boundary, request authentication, rate limiting, routing | None |
| `identity-service` | TypeScript, NestJS | Accounts, credentials, refresh sessions, password reset, admin account commands | PostgreSQL `identity_db` |
| `project-service` | TypeScript, NestJS | Projects, tree metadata, membership, invitations | PostgreSQL `project_db` |
| `collaboration-service` | TypeScript, Hocuspocus | Yjs synchronization, snapshots, updates, awareness and flush | MongoDB `collaboration_db` |
| `compile-service` | Go | Isolated LaTeX compilation and artifact production | PostgreSQL `compile_db`, Redis queue, object storage |
| `ai-research-service` | Python, FastAPI | AI detection and research-analysis operations | PostgreSQL `research_db` when persistence is required |
| `notification-service` | TypeScript worker | Email templates, delivery, retry and provider integration | PostgreSQL `notification_db`, message queue |

Sharing remains a module of `project-service`. Admin account management remains
a module of `identity-service`. They may become separate services only after a
clear scaling, security, ownership, or deployment requirement appears.

## TypeScript/NestJS service layout

Services use the conventional NestJS layout: one directory per module, each
holding its own module, controller, service, and repository. See
[ADR 0001](../adr/0001-flat-nestjs-module-layout.md) for why the earlier
four-layer (domain/application/infrastructure/presentation) layout was dropped.

```text
services/identity-service/
├── src/
│   ├── main.ts
│   ├── app.module.ts
│   ├── modules/
│   │   ├── auth/
│   │   │   ├── auth.module.ts
│   │   │   ├── auth.controller.ts
│   │   │   ├── auth.service.ts        # business rules
│   │   │   ├── auth.repository.ts     # SQL and transactions
│   │   │   ├── token.service.ts
│   │   │   ├── password-hasher.ts
│   │   │   ├── dto/
│   │   │   ├── guards/
│   │   │   └── decorators/
│   │   ├── users/
│   │   │   ├── users.module.ts
│   │   │   ├── users.controller.ts
│   │   │   ├── users.service.ts
│   │   │   ├── users.repository.ts
│   │   │   └── dto/
│   │   ├── admin/
│   │   │   ├── admin.module.ts
│   │   │   ├── admin.controller.ts
│   │   │   ├── admin.service.ts
│   │   │   ├── admin.repository.ts
│   │   │   ├── dto/
│   │   │   └── guards/
│   │   └── health/
│   ├── database/
│   │   ├── data-source.ts
│   │   ├── entities/
│   │   └── cli/
│   ├── generated/
│   └── shared/
│       ├── config/
│       ├── http/
│       └── validation.ts
├── migrations/
├── test/
│   ├── unit/
│   ├── integration/
│   └── fixtures/
├── package.json
├── tsconfig.json
├── Dockerfile
├── .env.example
└── README.md
```

Layering rules inside a module:

```text
controller -> service -> repository -> database
```

A controller must not touch a repository directly, and a repository must not
contain business rules. A module that needs another module's capability imports
that module and uses what it exports; it must not reach into its files.

Generated transport code stays under `generated` and must never contain
business logic.

## Go service layout

```text
services/compile-service/
├── cmd/
│   ├── api/main.go
│   └── worker/main.go
├── internal/
│   ├── domain/
│   ├── application/
│   ├── infrastructure/
│   │   ├── postgres/
│   │   ├── redis/
│   │   ├── storage/
│   │   └── texlive/
│   ├── transport/
│   │   ├── grpc/
│   │   └── messaging/
│   └── generated/protobuf/
├── migrations/
├── test/
├── go.mod
├── go.sum
├── Dockerfile
├── .env.example
└── README.md
```

Application code remains under `internal` so other Go modules cannot import the
compile service's private business implementation.

`compile-service` uses a flatter package layout under `internal` instead of the
layers above; see [ADR 0002](../adr/0002-compile-service.md).

## Python service layout

```text
services/ai-research-service/
├── src/app/
│   ├── main.py
│   ├── domain/
│   ├── application/
│   │   ├── use_cases/
│   │   └── ports/
│   ├── infrastructure/
│   │   ├── ai_providers/
│   │   ├── persistence/
│   │   ├── messaging/
│   │   └── storage/
│   ├── presentation/
│   │   ├── http/
│   │   └── consumers/
│   └── generated/
├── tests/
│   ├── unit/
│   └── integration/
├── migrations/
├── pyproject.toml
├── uv.lock
├── Dockerfile
├── .env.example
└── README.md
```

## Repository rules

1. A service must not import source code from another service.
2. A service must not connect to another service's database.
3. Cross-service communication uses OpenAPI, protobuf, or versioned event
   schemas under `contracts`.
4. Generated transport code belongs to the consuming service's `generated`
   directory and must never contain business logic.
5. `libs` contains technical capabilities only. Domain entities such as `User`,
   `Project`, or `Member` must not be shared libraries.
6. Every service owns its dependency manifest and lockfile, migrations, tests, Dockerfile,
   `.env.example`, and operational README.
7. Each service uses its native tools. TypeScript services use npm with their own
   `package.json` and `package-lock.json`, Go uses Go modules, and Python uses
   uv/pyproject. Docker Compose coordinates the complete local stack.
8. `Dockerfile` builds one service. Compose, Kubernetes, Helm, and Terraform
   belong under `deploy`.
9. Secrets and real `.env` files must never be committed.
10. Structural exceptions require an ADR under `docs/adr`. See
    [ADR 0001](../adr/0001-flat-nestjs-module-layout.md) for the NestJS module
    layout decision.

## Naming conventions

- Deployable directories end in `-service`, except `api-gateway`.
- Database names use snake case, for example `identity_db`.
- Events use past tense, for example `ProjectDeleted` or `AccountBanned`.
- Commands use imperative names, for example `CompileProject`.
- Public contracts are versioned before a breaking change is introduced.
