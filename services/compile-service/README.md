# Compile service

Go service that turns a project into a PDF. It owns PostgreSQL `compile_db`
(job history), the Redis stream `compile:jobs`, and the `compile-outputs`
bucket. Design and sandbox decisions: [ADR 0002](../../docs/adr/0002-compile-service.md).

One image, two commands:

| Command | Role |
|---|---|
| `compile-api` | Public endpoints behind api-gateway; authorizes, records, and queues jobs |
| `compile-worker` | Takes jobs from the queue, fetches the project from project-service, runs `latexmk`, stores the PDF, reports the result |

## Endpoints

Matching `contracts/openapi.yaml`, routed by api-gateway ahead of `/api/projects`:

- `POST /api/projects/{projectId}/compilations` (owner, editor): `202 {jobId, status: "Queued"}`.
  A project has one open job at a time; compiling again returns it.
- `GET /api/projects/{projectId}/compilations/{jobId}` (any member): status, log
  tail, `errorCode`, and `pdfUrl` once succeeded.
- `GET /api/projects/{projectId}/compilations/{jobId}/pdf` (any member): the PDF.
  Browsers must fetch it with the access token and show it through an object URL.
- `GET /health`

Error codes recorded on failed jobs: `LATEX_ERROR`, `COMPILE_TIMEOUT`,
`INVALID_MAIN_ENTRY`, `INVALID_SOURCE`, `SOURCE_UNAVAILABLE`, `OUTPUT_TOO_LARGE`,
`STORAGE_UNAVAILABLE`, `COMPILER_UNAVAILABLE`, `QUEUE_UNAVAILABLE`, `COMPILE_ABANDONED`.

## How a compile runs

1. The worker claims the job in PostgreSQL, so two workers never run it at once.
2. It writes the project into `WORK_DIR/{projectId}`, keeping `.latexmk-build`
   from the previous run so `latexmk` reuses `.aux`, `.toc`, and `.bbl` files.
3. `pdflatex` is the default; `% !TEX program = xelatex` (or `lualatex`) in the
   first lines of the main file selects another engine.
4. `latexmk` runs with shell escape off, paranoid file access, an environment
   without credentials, and a `COMPILE_TIMEOUT_SECONDS` limit that kills the whole
   process group. Compose also caps the worker's memory and process count.
5. The PDF goes to `compile-outputs/{jobId}/output.pdf`; the result is reported to
   project-service and the queue entry is acknowledged last, so a crashed worker's
   job is picked up again.

A worker holds a job for at most `COMPILE_TIMEOUT_SECONDS` plus 90 seconds for
the calls around the LaTeX run, and the queue only offers the job to another
worker a minute after that. A slow worker therefore gives up before a second one
starts, so two workers never compile into the same build directory. Recording the
outcome uses its own 30-second budget, so a job that ran out of time is still
written as failed instead of looking like it is still running.

## Retention

`compile-worker` runs a small daily cleanup at 03:00 in `CLEANUP_TIMEZONE`
(`Asia/Bangkok` by default). It retains terminal jobs for
`COMPILE_RETENTION_DAYS` (30 by default), deletes each MinIO PDF first, then
deletes its `compile_jobs` row. A storage error leaves the row in place for the
next daily run.

## Layout

```text
cmd/api/            # HTTP server
cmd/worker/         # queue loop and job handling
internal/config/    # environment settings
internal/httpapi/   # handlers and access-token check
internal/jobs/      # PostgreSQL store and migrations runner
internal/latex/     # workspace preparation and latexmk sandbox
internal/projects/  # project-service internal API client
internal/queue/     # Redis Streams
internal/storage/   # S3-compatible PDF storage
migrations/         # embedded SQL, applied at startup
```

## Run

From the repository root, like the rest of the stack:

```powershell
docker compose --env-file deploy/local/.env -f deploy/local/compose.yaml up -d --build compile-api compile-worker
```

The image is based on `texlive/texlive:latest-full` pinned by digest (about 2.6 GB
compressed), so the first build downloads it.

## Quality checks

```powershell
gofmt -l .
go vet ./...
go test ./...
go run golang.org/x/vuln/cmd/govulncheck@latest ./...
```

Unit tests cover handlers, job flow, retention cleanup, engine detection, path
safety, and log parsing. They do not need PostgreSQL, Redis, MinIO, or TeX Live.
