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

## Compile throughput profile

The local worker defaults to **12 concurrent jobs and a 4 GiB memory limit**.
This profile was measured on an i5-14600K / 32 GiB host with about 16 GiB assigned
to Docker Desktop. It favors processing more queued documents over the latency
of each document. Other services still need CPU and memory headroom.

Override these values in the ignored `deploy/local/.env` when tuning another host:

```dotenv
COMPILE_WORKER_CONCURRENCY=12
COMPILE_WORKER_MEMORY_LIMIT=4g
COMPILE_FAST_PDFLATEX=true
```

Apply just the worker settings without restarting its dependencies:

```powershell
docker compose --env-file deploy/local/.env -f deploy/local/compose.yaml up -d --no-deps --no-build compile-worker
```

For a latency-oriented workstation, start with 2–4 slots and measure again.
The optimized pdfLaTeX pipeline is integrated and enabled in this profile, with
latexmk fallback for unsupported documents. Set `COMPILE_FAST_PDFLATEX=false` to
use the original compiler path. See [compile service](../../services/compile-service/README.md)
for cache behavior, compatibility, and the PDF compression tradeoff.

The applied profile passed a real gateway burst of 12 distinct cold 114-page
projects in **7.49 seconds**, versus **18.16 seconds** before integration. All PDFs
matched the baseline at 108 DPI. Repeating those unchanged projects completed in
**0.28 seconds** with byte-identical cached PDFs. Timings end at server completion,
before browser download/render, and do not establish a 1,000-job latency guarantee.
Measure again with the document mix and other services that will run on the host.

## AI runtime

The detector starts on CPU by default, preloads its model before readiness, and
mounts `demo_package/model` and `demo_package/calibration` read-only. No AI port is
published. CUDA is opt-in through `compose.gpu.yaml`; see
[AI service](../../services/ai-service/README.md) for commands, limits and FE migration.
When model assets are outside the repository, configure `AI_MODEL_HOST_DIR`
and `AI_CALIBRATION_HOST_DIR` in the local environment. Both mounts are read-only;
missing directories cause an explicit mount failure rather than an empty model.

## Academic revision

The revision service ships as a Windows x64 bundle with its own Python, llama.cpp
and models (about 10.4 GB), so it runs on the host rather than in Compose. It is
separate from the RIVF detector: do not point `AI_MODEL_DIR` at it. The bundle is
not in Git; `models/.gitignore` keeps it out.

```powershell
# Once: extract academic-revision-windows-x64.zip so models/academic-revision/ exists
tar.exe -xf models/academic-revision-windows-x64.zip -C models
.\models\academic-revision\run.ps1 --verify

# Each time. --gpu-layers 99 uses Vulkan; 0 forces CPU.
.\models\academic-revision\run.ps1 --gpu-layers 99
Invoke-RestMethod http://127.0.0.1:8100/readyz
```

Models take about 30 seconds to load; until then the routes answer
`503 DEPENDENCY_UNAVAILABLE`. The gateway reaches the service at
`REVISION_URL`, by default `http://host.docker.internal:8100`.

**Keep the default `--host 127.0.0.1`.** The service has no authentication, so
`--host 0.0.0.0` lets anyone on the network read jobs and use the model. Docker
Desktop reaches a loopback service through `host.docker.internal` without it.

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
