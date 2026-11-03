from uuid import uuid4

from fastapi.responses import JSONResponse


class ApiError(Exception):
    def __init__(self, status, code, message):
        self.status, self.code, self.message = status, code, message


def error_response(error, request_id=None):
    return JSONResponse(
        status_code=error.status,
        content={"success": False, "code": error.code, "message": error.message,
                 "requestId": request_id or str(uuid4())},
        headers={"Retry-After": "1"} if error.code == "AI_BUSY" else None,
    )
