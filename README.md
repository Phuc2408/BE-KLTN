# BE-KLTN

Polyglot microservice backend for the KLTN LaTeX Studio.

## Architecture sources of truth

- [Repository structure](docs/architecture/repository-structure.md)
- [HTTP and realtime contracts](contracts/README.md)
- [Authorization rules](contracts/authorization.md)
- [Frontend endpoint migration](contracts/endpoint-matrix.md)

New services must follow the repository structure document and communicate
through versioned contracts. A service must not read another service's database.

## Local infrastructure

See [deploy/local/README.md](deploy/local/README.md) to run PostgreSQL, MongoDB,
Redis, MinIO, and Mailpit with Docker Compose.

The first application service is available under
[`services/identity-service`](services/identity-service). It implements the
contracted authentication, refresh-session, password-reset, and profile flows
with NestJS and PostgreSQL.
