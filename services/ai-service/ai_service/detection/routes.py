from typing import Annotated, Literal

from fastapi import APIRouter, File, Form, Request, UploadFile
from pydantic import BaseModel, ConfigDict, Field, model_validator
from starlette.concurrency import run_in_threadpool

from ..errors import ApiError

router = APIRouter(prefix="/api/ai", tags=["AI"])


class DetectRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    text: str = Field(min_length=1, max_length=200000)
    sourceFormat: Literal["text", "latex"] = "text"
    projectId: str | None = Field(default=None, min_length=1, max_length=128, pattern=r"^[A-Za-z0-9_-]+$")
    nodeId: str | None = Field(default=None, min_length=1, max_length=128, pattern=r"^[A-Za-z0-9_-]+$")

    @model_validator(mode="after")
    def validate_scope(self):
        if self.nodeId and not self.projectId:
            raise ValueError("nodeId requires projectId")
        return self


async def authorize(request, project_id, node_id):
    await request.app.state.project_access.check(
        project_id, node_id, request.state.user_id, request.headers.get("authorization", ""),
    )


@router.post("/detect")
async def detect(body: DetectRequest, request: Request):
    await authorize(request, body.projectId, body.nodeId)
    return await run_in_threadpool(request.app.state.detection.analyze, body.text, source_format=body.sourceFormat)


@router.post("/detect-file")
async def detect_file(
    request: Request,
    file: Annotated[UploadFile, File()],
    projectId: Annotated[str | None, Form()] = None,
    nodeId: Annotated[str | None, Form()] = None,
):
    try:
        scope = DetectRequest(text="upload", projectId=projectId, nodeId=nodeId)
        await authorize(request, scope.projectId, scope.nodeId)
        if not (file.filename or "").lower().endswith((".pdf", ".txt")):
            raise ApiError(400, "VALIDATION_FAILED", "Only .txt and .pdf files are supported")
        limit = request.app.state.settings.max_upload_bytes
        data = await file.read(limit + 1)
        if len(data) > limit:
            raise ApiError(413, "UPLOAD_TOO_LARGE", "File exceeds the configured upload limit")
        return await run_in_threadpool(request.app.state.detection.analyze_file, data, file.filename)
    finally:
        await file.close()
