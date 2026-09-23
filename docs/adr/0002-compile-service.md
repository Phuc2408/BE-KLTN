# 2. Compile service design

Status: Accepted
Date: 2026-09-15

## Context

The editor needs `POST /projects/{projectId}/compilations` and
`GET /projects/{projectId}/compilations/{jobId}` from `contracts/openapi.yaml`.
`docs/architecture/repository-structure.md` assigns compilation to a Go
`compile-service` that owns PostgreSQL `compile_db`, a Redis queue, and object
storage. Project files, assets, and membership belong to `project-service`, and
no service may read another service's database or storage.

A LaTeX run is CPU-bound work inside the `pdflatex`/`xelatex` process, not in the
service's own code. How many compiles run at once is limited by CPU and memory,
so the service must bound concurrency and kill runaway processes. LaTeX can also
read files and run shell commands, so untrusted documents must be contained.

## Decision

### Runtime and layout

- Go, with two binaries from one module: `cmd/api` (HTTP) and `cmd/worker`
  (compiles).
- A small package layout instead of the four-layer Go layout in
  `repository-structure.md`, matching the flat style adopted by ADR 0001:

  ```text
  services/compile-service/
  ├── cmd/api/main.go
  ├── cmd/worker/main.go
  ├── internal/
  │   ├── config/      # environment settings
  │   ├── jobs/        # job model and PostgreSQL repository
  │   ├── queue/       # Redis Streams producer and consumer
  │   ├── storage/     # S3-compatible output storage
  │   ├── projects/    # client for project-service's internal API
  │   ├── latex/       # latexmk runner and sandbox limits
  │   └── httpapi/     # public handlers and access-token check
  ├── migrations/
  ├── Dockerfile
  └── go.mod
  ```

- One image for both binaries: build Go in `golang`, copy the binaries into
  `texlive/texlive:latest-full` (full scheme, no documentation), pinned by
  digest because Docker Hub publishes no dated tags for the current release.
  Font caches are generated at image build time.

### Flow

1. The gateway routes `/api/projects/{projectId}/compilations[/...]` to the
   compile API, ahead of the general `/api/projects` rule.
2. The API verifies the access token, asks project-service for the caller's
   role, and requires `owner` or `editor`. It inserts a `queued` job into
   `compile_db` and adds its id to the Redis stream `compile:jobs`, then answers
   `202`. A project has at most one queued or running job; compiling again while
   one is open returns that job.
3. A worker reads the stream through a consumer group, marks the job `running`,
   and fetches the project snapshot from project-service: text files with
   content, assets with short-lived download URLs, and the main entry path.
4. The worker writes the snapshot into a per-project build directory kept
   between runs, so `latexmk` reuses `.aux`, `.toc`, and `.bbl` files, and runs:

   ```bash
   latexmk -pdf -interaction=nonstopmode -halt-on-error -file-line-error <main>
   ```

   `pdflatex` is the default. A `% !TEX program = xelatex` (or `lualatex`) line
   in the first lines of the main file selects another engine.
5. The worker uploads `output.pdf` to the `compile-outputs` bucket under the
   job id, stores the log tail in `compile_db`, marks the job `succeeded` or
   `failed`, acknowledges the stream entry, and reports the result to
   project-service. When a later compile request finds an open job older than
   15 minutes, it marks that job `failed` with `COMPILE_ABANDONED` and reports
   it once before accepting the new job.
6. The editor polls `GET .../compilations/{jobId}` until the job finishes.

PostgreSQL is the source of truth for job state; Redis only delivers job ids.
A worker gives a job up once its budget (the compile timeout plus room for the
surrounding calls) expires, and the queue offers an unacknowledged entry to
another worker only a minute later, so a slow worker is never still compiling
when a second one starts on the same build directory. A job already finished in
the database is acknowledged without running again.

The worker also runs a small daily retention cleanup at 03:00 in
`CLEANUP_TIMEZONE` (default `Asia/Bangkok`). It deletes PDFs and then terminal
job rows older than `COMPILE_RETENTION_DAYS` (default 30); a PDF deletion error
keeps its row for the next run.

### Sandbox

The worker runs `latexmk` directly inside its own container, not in a
container per job, because a per-job container requires mounting the Docker
socket, which would hand the worker control of the host.

- Shell escape disabled; `openin_any=p` and `openout_any=p` so a document can
  neither read absolute paths such as `/etc/passwd` nor write outside its
  build directory.
- The LaTeX process runs as a non-root user with an empty environment (no
  database, Redis, or storage credentials) in its own process group.
- Wall-clock timeout (default 120 s) kills the whole process group; memory and
  output size are capped.
- Concurrent compiles per worker default to the number of CPU cores.

### Service-to-service calls

- project-service exposes the internal API in
  `contracts/internal/project-service.yaml` under `/internal`. The gateway only
  proxies `/api`, and services publish no ports, so these routes are unreachable
  from outside; each call also carries a shared `X-Internal-Token`.
- The worker reports results with `PUT /internal/projects/{projectId}/compile-result`.
  project-service keeps only the latest finished job per project and ignores a
  report older than the one it holds.

### Delivering the PDF

The editor shows the PDF in an `<iframe>`, which cannot send an `Authorization`
header. Therefore:

- `GET /projects/{projectId}/compilations/{jobId}/pdf` in the public contract is
  served by the compile API with the usual access-token and membership check.
- `pdfUrl` in `CompileJob` and `FileContentResponse` is that relative path.
- The frontend fetches it with the access token and shows it through an object
  URL, as it already does for asset previews.

Rejected: presigned storage URLs, which would require exposing object storage to
browsers, and unauthenticated capability URLs, which leak through history and
logs.

## Consequences

- Two more contracts to maintain: the internal project-service API and the
  public PDF endpoint. The contract validator's operation list must include the
  new public operation.
- The frontend must switch from polling file content to polling the compile job
  and must fetch the PDF with the access token.
- A per-project build cache lives on each worker's disk; a job that lands on
  another worker starts from a cold cache.
- Containing LaTeX inside the worker container is weaker than a per-job
  container or a microVM. It is accepted for v1; a stronger boundary can replace
  `internal/latex` later without changing the flow.
- The optional `sourceRevision` contract field is not used while collaboration
  is future scope; a compile uses the files as stored when the worker starts.
