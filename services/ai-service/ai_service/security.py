import jwt
import httpx
from urllib.parse import quote

from .errors import ApiError


def authenticate(authorization, settings):
    try:
        if not authorization.startswith("Bearer "):
            raise ValueError()
        claims = jwt.decode(
            authorization[7:], settings.jwt_secret, algorithms=["HS256"],
            issuer=settings.jwt_issuer, audience=settings.jwt_audience,
            options={"require": ["exp", "sub", "iss", "aud"]},
        )
        if claims.get("typ") != "access" or not isinstance(claims["sub"], str) or not claims["sub"]:
            raise ValueError()
        return claims["sub"]
    except (jwt.PyJWTError, ValueError, TypeError, OverflowError):
        raise ApiError(401, "AUTH_ACCESS_TOKEN_INVALID", "Access token is missing or invalid") from None


class ProjectAccess:
    def __init__(self, settings, client):
        self.settings, self.client = settings, client

    async def check(self, project_id, node_id, user_id, authorization):
        if not project_id:
            return
        project = quote(project_id, safe="")
        try:
            response = await self.client.get(
                f"{self.settings.project_url}/internal/projects/{project}/members/{quote(user_id, safe='')}",
                headers={"X-Internal-Token": self.settings.internal_token},
            )
            if response.status_code in (403, 404):
                raise ApiError(403, "PROJECT_FORBIDDEN", "Project access is not allowed")
            response.raise_for_status()
            access = response.json()
            if access.get("role") not in ("owner", "editor"):
                raise ApiError(403, "PROJECT_FORBIDDEN", "Project access is not allowed")
            if access.get("status") != "active":
                raise ApiError(409, "PROJECT_STATE_CONFLICT", "Restore the project before using AI tools")
            if node_id:
                response = await self.client.get(
                    f"{self.settings.project_url}/api/projects/{project}/files/{quote(node_id, safe='')}",
                    headers={"Authorization": authorization},
                )
                if response.status_code in (403, 404):
                    raise ApiError(403, "PROJECT_FORBIDDEN", "Project file access is not allowed")
                response.raise_for_status()
        except (httpx.HTTPError, ValueError, TypeError, AttributeError):
            raise ApiError(503, "DEPENDENCY_UNAVAILABLE", "Project service is unavailable") from None
