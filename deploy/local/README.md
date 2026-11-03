# Local infrastructure

This Compose stack provides development-only infrastructure and runnable
application services as they are implemented. It currently includes the NestJS
API gateway, identity service, project service, and compile service (API and
worker), plus the internal Python AI service.

## Requirements

- Docker Desktop with Docker Compose v2
- At least 4 GB of memory for infrastructure, plus several GB for the AI model

## Start

From the repository root:

```powershell
node deploy/local/validate-config.mjs
Copy-Item deploy/local/.env.example deploy/local/.env
docker compose --env-file deploy/local/.env -f deploy/local/compose.yaml config
docker compose --env-file deploy/local/.env -f deploy/local/compose.yaml up -d
docker compose --env-file deploy/local/.env -f deploy/local/compose.yaml ps
```

## Local endpoints

| Dependency | Host endpoint | Container endpoint |
|---|---|---|
| API gateway (frontend entry point) | `http://localhost:3000/api` | `http://api-gateway:3000/api` |
| Identity service (internal; reach it through the gateway) | not published | `http://identity-service:3001` |
| Project service (internal; reach it through the gateway) | not published | `http://project-service:3002` |
| Compile API (internal; reach it through the gateway) | not published | `http://compile-api:3003` |
| AI service (internal; reach it through the gateway) | not published | `http://ai-service:3004` |
| PostgreSQL | `localhost:5432` | `postgres:5432` |
| MongoDB | `localhost:27017` | `mongodb:27017` |
| Redis | `localhost:6379` | `redis:6379` |
| MinIO S3 API | `http://localhost:9000` | `http://minio:9000` |
| MinIO console | `http://localhost:9001` | N/A |
| Mailpit SMTP | `localhost:1025` | `mailpit:1025` |
| Mailpit web UI | `http://localhost:8025` | `http://mailpit:8025` |

Services running on the host use the host endpoints. Services running inside
Compose use the container endpoints and Docker DNS names.

## AI runtime

The detector starts on CPU by default, preloads its model before readiness, and
mounts `demo_package/model` and `demo_package/calibration` read-only. No AI port is
published. CUDA is opt-in through `compose.gpu.yaml`; see
[AI service](../../services/ai-service/README.md) for commands, limits and FE migration.
When model assets are outside the repository, configure `AI_MODEL_HOST_DIR`
and `AI_CALIBRATION_HOST_DIR` in the local environment. Both mounts are read-only;
missing directories cause an explicit mount failure rather than an empty model.

## Persistence and reset

Named volumes preserve data across ordinary restarts:

```powershell
docker compose --env-file deploy/local/.env -f deploy/local/compose.yaml down
```

Database initialization scripts run only when their data volumes are first
created. To intentionally erase all local infrastructure data and initialize it
again:

```powershell
docker compose --env-file deploy/local/.env -f deploy/local/compose.yaml down -v
```

The `-v` operation permanently deletes local PostgreSQL, MongoDB, Redis, MinIO,
and Mailpit data. Do not run it against a Compose project containing important
data.

## Local credentials

The committed `.env.example` contains development-only values. Copy it to the
ignored `.env` file and change values locally when needed. Staging and production
must use an external secret manager and must never reuse these credentials.
