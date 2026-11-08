# BE-KLTN

Backend for the KLTN LaTeX Studio. Five application services are configured in
Docker Compose: API gateway, identity, project, compile, and AI.

## Architecture sources of truth

- [FTISU LMS OAuth/OIDC integration and activation](docs/integrations/ftisu.md)

- [Repository structure](docs/architecture/repository-structure.md)
- [HTTP and realtime contracts](contracts/README.md)
- [Authorization rules](contracts/authorization.md)
- [Frontend endpoint migration](contracts/endpoint-matrix.md)

The public `openapi.yaml` also reserves collaboration, research, and email
delivery operations for later phases. The internal AI service implements RIVF
text/file detection; other research capabilities return `503 DEPENDENCY_UNAVAILABLE`.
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

[`services/ai-service`](services/ai-service) runs the A-prime/RIVF detector behind
the gateway. It exposes no host port in Compose; model assets are mounted
read-only from `demo_package`. The FE uses the detector contract in real mode;
full mock mode remains explicit.

The frontend talks only to [`services/api-gateway`](services/api-gateway) at
`http://localhost:3000/api`. The gateway authenticates requests, applies rate
limits, and forwards each request to the service that owns its path.
