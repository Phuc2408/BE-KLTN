import logging
from contextlib import asynccontextmanager

import httpx
from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from pydantic import ValidationError
from starlette.concurrency import run_in_threadpool
from starlette.exceptions import HTTPException

from .config import Settings
from .detection.routes import router as detection_router
from .detection.service import DetectionService, load_detector
from .errors import ApiError, error_response
from .middleware import RequestBoundary
from .research import router as research_router
from .security import ProjectAccess


def create_app(settings=None, detector_factory=None, project_access=None):
    settings = settings or Settings.from_env()

    @asynccontextmanager
    async def lifespan(app):
        app.state.ready = False
        detector = await run_in_threadpool(detector_factory or load_detector, settings)
        app.state.detection = DetectionService(detector)
        async with httpx.AsyncClient(timeout=10, follow_redirects=False) as client:
            app.state.project_access = project_access or ProjectAccess(settings, client)
            app.state.ready = True
            try:
                yield
            finally:
                app.state.ready = False

    app = FastAPI(title="KLTN internal AI service", version="0.1.0", lifespan=lifespan,
                  docs_url=None, redoc_url=None, openapi_url=None)
    app.state.settings = settings
    app.state.ready = False
    app.add_middleware(RequestBoundary, settings=settings)
    app.include_router(detection_router)
    app.include_router(research_router)

    @app.get("/health")
    async def health():
        return {"status": "ok"}

    @app.get("/ready")
    async def ready():
        if not app.state.ready:
            raise ApiError(503, "DEPENDENCY_UNAVAILABLE", "AI detector is not ready")
        return {"status": "ok", "modelLoaded": True}

    @app.exception_handler(ApiError)
    async def api_error(request: Request, exc):
        return error_response(exc, request.state.request_id)

    async def validation_error(request: Request, _exc):
        return error_response(ApiError(400, "VALIDATION_FAILED", "Request body or fields are invalid"),
                              request.state.request_id)

    app.add_exception_handler(RequestValidationError, validation_error)
    app.add_exception_handler(ValidationError, validation_error)

    @app.exception_handler(HTTPException)
    async def http_error(request: Request, exc):
        code = "ROUTE_NOT_FOUND" if exc.status_code == 404 else "VALIDATION_FAILED"
        return error_response(ApiError(exc.status_code, code, "Request is not supported"), request.state.request_id)

    @app.exception_handler(Exception)
    async def unexpected_error(request: Request, _exc):
        logging.getLogger(__name__).exception("AI request failed")
        return error_response(ApiError(500, "INTERNAL_ERROR", "An unexpected error occurred"), request.state.request_id)

    return app
