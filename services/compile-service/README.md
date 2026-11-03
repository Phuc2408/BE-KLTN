# Compile service

Go service that turns a project into a PDF. It owns PostgreSQL `compile_db`
(job history), the Redis stream `compile:jobs`, and the `compile-outputs`
bucket. Design and sandbox decisions: [ADR 0002](../../docs/adr/0002-compile-service.md).

One image, two commands:

| Command | Role |
|---|---|
| `compile-api` | Public endpoints behind api-gateway; authorizes, records, and queues jobs |
| `compile-worker` | Takes jobs from the queue, fetches the project from project-service, compiles it, stores the PDF, reports the result |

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
4. With `COMPILE_FAST_PDFLATEX=true`, supported pdfLaTeX documents use the optimized
   pipeline described below. Other engines and unsupported documents use `latexmk`.
   Both run with shell escape off, paranoid file access, an environment
   without credentials, and a `COMPILE_TIMEOUT_SECONDS` limit that kills the whole
   process group. Compose also caps the worker's memory and process count.
5. The PDF goes to `compile-outputs/{jobId}/output.pdf`; the result is reported to
   project-service and the queue entry is acknowledged last, so a crashed worker's
   job is picked up again.

### Optimized pdfLaTeX pipeline

The local Compose profile enables `COMPILE_FAST_PDFLATEX=true`. The worker prepares
a project-local preamble format, runs intermediate TeX passes in draft mode, runs
Biber when its inputs change, then produces a full PDF. It only accepts the PDF
after auxiliary files and rerun diagnostics have converged. Draft output is never
published. Biber extraction is warmed during image build and worker startup.

An unchanged project can reuse its completed PDF. The cache key covers the entry
point, all source and asset bytes, pipeline policy, and TeX runtime version; the
cached PDF is also hashed before reuse. Bibliography invalidation includes actual
`.bib` contents, not just the BCF control file. Caches stay within each project's
workspace. A custom runtime should change `COMPILE_TEX_CACHE_VERSION` when its TeX
installation changes; without this variable, cache keys change at process startup.

Unsupported cases, including BibTeX, index/glossary tools, custom latexmk settings,
and failed format preparation, fall back to the existing `latexmk` pipeline within
the same overall timeout. The fast build directory is separate from latexmk's
auxiliary files. Set `COMPILE_FAST_PDFLATEX=false` to disable the optimization.

The fast pipeline uses PDF compression level 1. In the measured 114-page fixture,
the PDF grew about 4.3% while all rendered pages, text, links, and bookmarks matched
the baseline. This tradeoff should be measured with other documents too.

A worker holds a job for at most `COMPILE_TIMEOUT_SECONDS` plus 90 seconds for
the calls around the LaTeX run, and the queue only offers the job to another
worker a minute after that. A slow worker therefore gives up before a second one
starts, so two workers never compile into the same build directory. Recording the
outcome uses its own 30-second budget, so a job that ran out of time is still
written as failed instead of looking like it is still running.

TeX logs can contain legacy font-encoding bytes. Logs and error summaries are
normalized to valid UTF-8, with NULs replaced, before they reach PostgreSQL or
project-service. The byte limits preserve whole Unicode characters, so log
truncation cannot leave an otherwise finished job stuck in `running`.

## Worker capacity

`WORKER_CONCURRENCY` sets the number of queue consumers that execute builds at
the same time. Go defaults to `runtime.NumCPU()` when it is omitted. The local
Compose throughput profile explicitly sets **12 slots and a 4 GiB memory cap**;
override it with `COMPILE_WORKER_CONCURRENCY` and `COMPILE_WORKER_MEMORY_LIMIT`
in `deploy/local/.env`.

The 12-slot profile was measured with 12 distinct cold clones of a 114-page project
through api-gateway on an i5-14600K / 32 GiB host. The baseline latexmk batch took
18.16 seconds; the integrated optimized batch took **7.49 seconds**, including source
downloads and PDF storage. Individual optimized worker jobs took 7.21–7.46 seconds.
Submitting the same 12 unchanged projects again finished in **0.28 seconds** using
the completed-PDF cache. These figures stop at server-side completion; browser
polling, PDF download, and rendering add latency.

All 24 jobs succeeded. All 12 cold outputs had 114 pages and matched the baseline
at 108 DPI, including extracted text, links, and bookmarks. Warm PDFs were byte
identical to their corresponding cold output. These are individual bursts on one
fixture, not a sustained-load guarantee or proof of 1,000 builds under five seconds.
More slots share CPU and memory; validate other document types and concurrent
AI/API work before raising concurrency further.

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
internal/latex/     # workspace, optimized pdfLaTeX pipeline and latexmk fallback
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
They also cover fast-path cache invalidation, bibliography changes, convergence,
fallback, input restoration, and cancellation. On a machine with Go and the pinned
TeX Live tools available, enable the real-TeX integration suite with
`LATEX_INTEGRATION=1 go test -v ./internal/latex -run TestRealLatex` (set the environment
variable separately in PowerShell). It checks references/TOC, Biber and edited
bibliographies, index fallback, syntax errors, and process timeout.
