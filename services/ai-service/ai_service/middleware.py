from uuid import uuid4

from .errors import ApiError, error_response
from .security import authenticate


class RequestBoundary:
    """Authenticate before parsing; bound even chunked/multipart request bodies."""

    def __init__(self, app, settings):
        self.app, self.settings = app, settings

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.app(scope, receive, send)
        state = scope.setdefault("state", {})
        state["request_id"] = str(uuid4())
        if scope["path"].startswith("/api/"):
            try:
                headers = dict(scope["headers"])
                state["user_id"] = authenticate(headers.get(b"authorization", b"").decode("latin-1"), self.settings)
                limit = self.settings.max_upload_bytes + 1024 * 1024
                size = 0
                chunks = []
                while True:
                    message = await receive()
                    if message["type"] == "http.disconnect":
                        return
                    chunk = message.get("body", b"")
                    size += len(chunk)
                    if size > limit:
                        raise ApiError(413, "UPLOAD_TOO_LARGE", "Request body exceeds the configured limit")
                    chunks.append(chunk)
                    if not message.get("more_body", False):
                        break
                body = b"".join(chunks)
                delivered = False

                async def bounded_receive():
                    nonlocal delivered
                    if not delivered:
                        delivered = True
                        return {"type": "http.request", "body": body, "more_body": False}
                    return await receive()

                return await self.app(scope, bounded_receive, send)
            except ApiError as exc:
                return await error_response(exc, state["request_id"])(scope, receive, send)
        return await self.app(scope, receive, send)
