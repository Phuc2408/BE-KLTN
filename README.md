# BE-KLTN

Backend for the KLTN LaTeX Studio. Four application services currently run in
Docker Compose: API gateway, identity, project, and compile.

## Architecture sources of truth

- [Repository structure](docs/architecture/repository-structure.md)
- [HTTP and realtime contracts](contracts/README.md)
- [Authorization rules](contracts/authorization.md)
- [Frontend endpoint migration](contracts/endpoint-matrix.md)

The public `openapi.yaml` also reserves collaboration, AI, research, and email
delivery operations for later phases. Those services are not in this repository
yet; the gateway returns `503 DEPENDENCY_UNAVAILABLE` for AI/research paths.
Services communicate through contracts and never read another service's database.

## Local infrastructure

See [deploy/local/README.md](deploy/local/README.md) to run PostgreSQL, MongoDB,
Redis, MinIO, and Mailpit with Docker Compose.

[`services/identity-service`](services/identity-service) implements
authentication, refresh sessions, password reset, profiles, admin controls, and
audit log with NestJS and PostgreSQL.

[`services/project-service`](services/project-service) owns projects, their
file tree, MinIO-backed assets, sharing, and invitations.

[`services/compile-service`](services/compile-service) is a Go API and worker
that compiles projects to PDF with TeX Live. Its worker also removes terminal
compile jobs and PDFs after the configured retention period.

The frontend talks only to [`services/api-gateway`](services/api-gateway) at
`http://localhost:3000/api`. The gateway authenticates requests, applies rate
limits, and forwards each request to the service that owns its path.
