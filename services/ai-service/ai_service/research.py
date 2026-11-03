from fastapi import APIRouter

from .errors import ApiError

router = APIRouter(prefix="/api/research", tags=["Research"])


async def unavailable():
    raise ApiError(503, "DEPENDENCY_UNAVAILABLE", "This AI capability has not been implemented")


for path in ("/review", "/plagiarism", "/guideline", "/references", "/figures"):
    router.add_api_route(path, unavailable, methods=["POST"], name=path.strip("/"))
