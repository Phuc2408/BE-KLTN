# Local stack

This Docker Compose stack runs the whole backend for development: the API
gateway, the identity, project, compile (API and worker) and AI services, and
PostgreSQL, MongoDB, Redis, MinIO and Mailpit. The frontend and the smoke tests
reach it only through the gateway at `http://localhost:3000/api`.

Run every command below in PowerShell from the repository root.

## Requirements

- Docker Desktop with Docker Compose v2.
- Node.js, to check the configuration and run the smoke tests.
- Disk: the images take about 14 GB, or about 23 GB with the CUDA AI image.
  TeX Live alone is over 9 GB, so the first build takes a while.
- Memory: give Docker Desktop at least 8 GB. The idle stack uses about 1 GB
  with the AI model on a GPU. On CPU the model adds at least its 1.7 GB of
  weights, and the compile worker can use up to 4 GiB while compiling.
- The AI model bundle, `demo_package`. It is not in Git: ask the repository
  owner for it.
- Optional: an NVIDIA GPU for the AI service.

## First run

1. Create the local environment file. Its development defaults work as they are.

   ```powershell
   Copy-Item deploy/local/.env.example deploy/local/.env
   node deploy/local/validate-config.mjs
   rtk proxy node services/identity-service/scripts/create-signing-key.mjs deploy/local/secrets/local-auth-ec.pem
   ```

2. Extract `demo_package` to the repository root, so that
   `demo_package/model/aprime_deberta` and `demo_package/calibration` exist.
   Git ignores this folder. To keep the bundle elsewhere, set
   `AI_MODEL_HOST_DIR` and `AI_CALIBRATION_HOST_DIR` in `deploy/local/.env` to
   those two folders; relative paths resolve from `deploy/local`.

3. Build and start the stack, with the AI service on CPU:

   ```powershell
   docker compose --env-file deploy/local/.env -f deploy/local/compose.yaml up -d --build
   ```

   With an NVIDIA GPU, add `compose.gpu.yaml`:

   ```powershell
   docker compose --env-file deploy/local/.env -f deploy/local/compose.yaml -f deploy/local/compose.gpu.yaml up -d --build
   ```

   Once you use the GPU file, pass it on every later `up`. Without it, Compose
   rebuilds the AI image for CPU and recreates its container without the GPU.

4. [Check that the stack works](#check-that-the-stack-works).

FTISU sign-in is off by default (`FTISU_ENABLED=false`). To turn it on, see
[FTISU integration](../../docs/integrations/ftisu.md).

The signing-key command exclusively creates an ignored EC P-256 private key;
run it once on existing installations before recreating identity-service with
this version. Back up the file securely and keep it stable across restarts.
Local password-recovery email is delivered to Mailpit at http://localhost:8025.
Production must use a real SMTP server with TLS and a persistent signing key.
The local browser client has no secret; never put a confidential client secret
in frontend environment variables. See [auth schema and rollout](../../docs/integrations/auth-contract.md).

### Without the AI bundle

No other service depends on the AI service. Start the others by name; Compose
also starts PostgreSQL, Redis and MinIO for them:

```powershell
docker compose --env-file deploy/local/.env -f deploy/local/compose.yaml up -d --build api-gateway identity-service project-service compile-api compile-worker mailpit
```

AI routes then answer `503 DEPENDENCY_UNAVAILABLE`.

## Check that the stack works

```powershell
docker compose --env-file deploy/local/.env -f deploy/local/compose.yaml ps
curl.exe http://localhost:3000/health
curl.exe http://localhost:3000/api/users/profile
```

- `ps` shows every container as `(healthy)`, except `minio-init`, which shows
  `Exited (0)` once it has created the buckets.
- `/health` returns `{"status":"ok"}`.
- `/api/users/profile` returns `AUTH_ACCESS_TOKEN_INVALID`: the request went
  through the gateway to the identity service.

The smoke tests exercise the services end to end through the gateway. They sign
in new accounts, so wait a minute between runs to stay under the sign-in rate
limit.

```powershell
cd services/identity-service
npm ci
$env:IDENTITY_BASE_URL = "http://localhost:3000/api"
npm run test:smoke

cd ../project-service
npm ci
npm run test:smoke
```

## Everyday commands

Add `-f deploy/local/compose.gpu.yaml` after `compose.yaml` if you use the GPU.

```powershell
# After pulling or changing code: rebuild the images that changed and recreate their containers.
# Without --build, the containers keep running the previous images.
docker compose --env-file deploy/local/.env -f deploy/local/compose.yaml up -d --build

# Recent logs of a service that is unhealthy or restarting
docker compose --env-file deploy/local/.env -f deploy/local/compose.yaml logs --tail 50 identity-service

# Stop the stack and keep its data
docker compose --env-file deploy/local/.env -f deploy/local/compose.yaml down
```

To erase the data as well, see [Persistence and reset](#persistence-and-reset).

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
and models (about 10.4 GB). It is separate from the RIVF detector: do not point
`AI_MODEL_DIR` at it. The bundle is not in Git; `models/.gitignore` keeps it out.
Extract it once so `models/academic-revision/` exists:

```powershell
tar.exe -xf models/academic-revision-windows-x64.zip -C models
```

On Windows, `deploy/local/start.ps1` starts the stack with the right one of the
ways below: Compose with an NVIDIA GPU, the host otherwise. It takes `-Build`
after new code and `-DryRun` to print what it would run.

```powershell
powershell -ExecutionPolicy Bypass -File deploy\local\start.ps1 -Build
```

It names the Compose file by its full path. If the stack was last started with
the drive letter in another case (`d:\` against `D:\`), Compose recreates the
containers that bind-mount a folder, the databases among them. Their data stays
in its volumes.

To start it yourself instead, choose one of the ways below. The gateway reaches
the service at `REVISION_URL`; until the models are loaded its routes answer
`503 DEPENDENCY_UNAVAILABLE`.

### In Compose (starts with the stack)

Set these in `deploy/local/.env`:

```dotenv
COMPOSE_PROFILES=revision
REVISION_URL=http://revision-service:8100
```

`docker compose ... up -d` then also starts `revision-llm` (llama.cpp's Linux
server on the bundle's Qwen2.5-7B GGUF) and `revision-service` (the bundle's
Python service, built from `deploy/local/revision/Dockerfile`). Both read the
models from the bundle, read-only; set `REVISION_BUNDLE_DIR` if it lives
elsewhere. Loading takes a minute or two; `revision-service` turns healthy when
`/readyz` does.

With an NVIDIA GPU, add `compose.gpu.yaml` as for the AI service: the LLM then
runs on the GPU, from llama.cpp's CUDA 12 image. This has not been run on an
NVIDIA machine yet; only the merged configuration was checked.

Docker Desktop gives containers no AMD or Intel GPU, so on such a machine the LLM
runs on the CPU in Compose, which is much slower than the host's Vulkan run
below. On the project laptop (Ryzen AI 7 350, Radeon 860M) a three-sentence job
took about 20 s on the host. In Compose the first one took about 100 s, and the
same job sent again had not finished after 400 s.

### On the Windows host (GPU)

```powershell
.\models\academic-revision\run.ps1 --verify         # once
.\models\academic-revision\run.ps1 --gpu-layers 99  # each time; 0 forces CPU
Invoke-RestMethod http://127.0.0.1:8100/readyz
```

Keep `REVISION_URL=http://host.docker.internal:8100` (the default) and leave the
`revision` profile off. Models take about 30 seconds to load.

**Keep the default `--host 127.0.0.1`.** The service has no authentication, so
`--host 0.0.0.0` lets anyone on the network read jobs and use the model. Docker
Desktop reaches a loopback service through `host.docker.internal` without it.
In Compose the service is likewise reachable only on the internal network.

### On another machine with a GPU

The gateway only needs `REVISION_URL`, so the service can run on a teammate's
GPU machine while the rest of the stack runs elsewhere. The gateway still signs
in users and binds each job to its user; the revision service itself has no
authentication, so reach it over a private network, never a public URL or
tunnel. These steps use [Tailscale](https://tailscale.com) on both machines and
have not been run end to end yet:

1. On the GPU machine, extract the bundle and start it on its Tailscale address
   only, which keeps it off the local network and the Internet:

   ```powershell
   .\models\academic-revision\run.ps1 --gpu-layers 99 --host 100.x.y.z
   ```

   Allow `python.exe` through Windows Firewall when asked, for private networks.
2. On the machine running the stack, set `REVISION_URL=http://100.x.y.z:8100` in
   `deploy/local/.env`, leave the `revision` profile off, and recreate the
   gateway: `docker compose ... up -d api-gateway`.
3. Check from the gateway's container that it reaches the service:

   ```powershell
   docker compose --env-file deploy/local/.env -f deploy/local/compose.yaml exec -T api-gateway node -e "fetch(process.env.REVISION_URL + '/readyz').then(r => r.text()).then(console.log)"
   ```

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
