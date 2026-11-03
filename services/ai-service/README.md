# AI service

Internal FastAPI service for AI capabilities. The first implemented module is
the A-prime/DeBERTa + RIVF detector from `demo_package`. Add future implementations
as separate modules beside `detection`; research routes already have explicit
unavailable handlers rather than simulated results.

Browsers call **api-gateway only**. Compose publishes no host port for this
service. It verifies the forwarded access JWT again, using the same HS256
secret, issuer and audience as identity-service. Project-scoped analysis checks
owner/editor membership and active status through project-service's internal
API. A supplied node must be a text file inside that project. Standalone text
analysis needs an authenticated account but no project.

## Endpoints

| Gateway endpoint | Behavior |
|---|---|
| `POST /api/ai/detect` | JSON `{ text, projectId?, nodeId? }`; clean prose, maximum 200,000 characters |
| `POST /api/ai/detect-file` | Multipart `file` (.txt UTF-8 or text-based .pdf), optional `projectId`, `nodeId`; default 20 MiB |
| `POST /api/research/{review,plagiarism,guideline,references,figures}` | `503 DEPENDENCY_UNAVAILABLE` until each module is implemented |

`GET /health` and `/ready` are internal probes, not gateway routes. Model loading
finishes during startup before readiness succeeds. Failed model loading stops
startup. Run exactly one Uvicorn worker per model/GPU; one analysis is admitted
at a time, including PDF extraction. A concurrent job returns `429 AI_BUSY` with
`Retry-After: 1`; no unbounded inference queue is created. CPU/PDF work runs in a
thread, so health checks and other requests remain responsive. Inference errors
release the slot and return a sanitized `503` response.

Responses use `{ success, message, data }`. `data` preserves the detector's
`estimation` (fraction and interval), `decision` (Z_k hypothesis test), `units`
(HMM localization), warnings and calibration metadata. `analyzedAt` is UTC.
Unit offsets use **UTF-16 code units into the returned normalized `text`**.
They must not be applied directly to an original LaTeX document or selection.
This replaces the previously reserved mock-only `overallScore/sentences` DTO;
FE transport/types/UI still need a separate migration before real detection
can be enabled there. The existing FE remains unchanged and mock-backed.

The service does not strip LaTeX, rewrite text, provide OCR, or read whole projects.
Use clean English CS-paper prose. Fewer than 5 s40 units returns
`422 AI_TEXT_LENGTH_INVALID`; fewer than 30 units produces warnings. Keep the
estimation interval, document decision and localization distinct in the UI.
Nominal 95% intervals have lower empirical coverage; see
[`demo_package/README.md`](../../demo_package/README.md) for research limitations.

## Compose

From the repository root, with the existing `deploy/local/.env`:

```powershell
docker compose --env-file deploy/local/.env -f deploy/local/compose.yaml up -d --build ai-service api-gateway
docker compose --env-file deploy/local/.env -f deploy/local/compose.yaml ps ai-service
```

CPU is the default. Model weights and calibration are read-only bind mounts
from `demo_package/model` and `demo_package/calibration`; no 1.7 GB model copy is
embedded in the image. Keep those directories available on the deployment host.
Allow several GB of RAM for DeBERTa plus the other services. CPU inference has
not been benchmarked. The gateway allows 120 seconds for AI requests; a future
long-document/job API can replace synchronous analysis if needed.

For an NVIDIA Docker host, explicitly opt in to the CUDA wheel and GPU device:

```powershell
docker compose --env-file deploy/local/.env -f deploy/local/compose.yaml -f deploy/local/compose.gpu.yaml up -d --build ai-service api-gateway
```

`AI_VRAM_FRACTION=0.5` caps the process allocator; batch size defaults to 4 and
shrinks on OOM. A unit that cannot fit at batch size 1 fails instead of retrying
forever. Increasing workers would duplicate the model and bypass the per-process
limit. `AI_PROXY_TIMEOUT_MS` only changes the gateway; the future FE integration
must configure a suitable request timeout too.

## Native development and tests

Use Python 3.12. From this directory:

```powershell
python -m venv .venv
.venv/Scripts/python -m pip install torch==2.11.0 --index-url https://download.pytorch.org/whl/cpu
.venv/Scripts/python -m pip install -r requirements.txt
Copy-Item .env.example .env
.venv/Scripts/python -m uvicorn ai_service.main:create_app --factory --env-file .env --host 127.0.0.1 --port 3004 --workers 1 --no-access-log
.venv/Scripts/python -B -m unittest discover -s tests -v
```

The unit suite uses injected detectors and HTTP transports, with no GPU,
network downloads, database, or model initialization. It covers authentication,
project scope, body limits, TXT/PDF errors, browser offsets, concurrent admission,
startup readiness, sanitized failures, and the batch-1 OOM regression.

CI installs only `requirements-api.txt` and runs `pip check` plus this unit suite
on Python 3.12. Torch, transformers and model assets are unnecessary for these
tests. The full `requirements.txt` includes the same API dependencies plus the
inference runtime. AI image publishing on `main` waits for the AI tests as well
as the existing NestJS and Go checks; model assets remain outside the image.

`detection/engine/{textprep,layer,pdf}.py` are vendored unchanged from the demo.
The scorer adds offline-only loading and the OOM termination fix; pipeline
asset paths are injected. The original demo, weights and calibration remain
unchanged. Preprocessing/calibration changes require re-verifying the research
pipeline rather than routine API refactoring.
