import asyncio
import io
import threading
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
from unittest.mock import Mock

import httpx
import jwt
from fastapi.testclient import TestClient

from ai_service.config import Settings
from ai_service.errors import ApiError
from ai_service.main import create_app
from ai_service.security import ProjectAccess

SETTINGS = Settings(
    jwt_secret="test-secret-with-at-least-thirty-two-characters",
    jwt_issuer="kltn-identity-service", jwt_audience="kltn-api",
    project_url="http://project-service:3002", internal_token="internal-token-at-least-thirty-two-characters",
    model_dir="unused", calibration_path="unused",
)


def bearer(**overrides):
    claims = {"sub": "user-1", "typ": "access", "iss": SETTINGS.jwt_issuer,
              "aud": SETTINGS.jwt_audience, "exp": int(time.time()) + 300}
    claims.update(overrides)
    return {"Authorization": "Bearer " + jwt.encode(claims, SETTINGS.jwt_secret, algorithm="HS256")}


class FakeDetector:
    def analyze(self, text, extra_warnings=()):
        if not text.strip() or text == "short":
            return {"ok": False, "error": "Text has fewer than five units"}
        return {"ok": True, "text": "\U0001f600 hello world", "n_units": 5, "n_words": 200,
                "units": [{"idx": 0, "start": 2, "end": 7, "score": 0.3, "post": 0.4,
                           "p": 0.03, "flagged": False, "flagged_p": False, "para": 0, "words": 30}],
                "estimation": {"pihat": 0.2, "pihat_clipped": 0.2, "interval": [0.1, 0.4],
                               "interval_clipped": [0.1, 0.4], "level": 0.95},
                "decision": {"flag": False, "p_value": 0.2}, "warnings": list(extra_warnings)}


class NoProject:
    async def check(self, *args):
        pass


class ServiceTests(unittest.TestCase):
    def setUp(self):
        self.detector = FakeDetector()
        self.factory = Mock(return_value=self.detector)
        self.project = NoProject()
        self.app = create_app(SETTINGS, self.factory, self.project)
        self.context = TestClient(self.app, raise_server_exceptions=False)
        self.client = self.context.__enter__()

    def tearDown(self):
        self.context.__exit__(None, None, None)

    def detect(self, text="long enough test input", **fields):
        return self.client.post("/api/ai/detect", json={"text": text, **fields}, headers=bearer())

    def test_preloads_once_and_keeps_health_internal(self):
        self.assertEqual(self.client.get("/ready").status_code, 200)
        self.detect()
        self.detect()
        self.factory.assert_called_once_with(SETTINGS)
        self.assertEqual(self.client.get("/docs").status_code, 404)

    def test_rejects_missing_expired_wrong_type_and_wrong_audience_tokens(self):
        for headers in ({}, {"Authorization": "Bearer invalid"}, bearer(exp=1), bearer(exp=None),
                        bearer(typ="refresh"), bearer(aud="wrong"), bearer(iss="wrong"), bearer(sub="")):
            with self.subTest(headers=bool(headers)):
                response = self.client.post("/api/ai/detect", json={"text": "test"}, headers=headers)
                self.assertEqual(response.status_code, 401)
                self.assertEqual(response.json()["code"], "AUTH_ACCESS_TOKEN_INVALID")

    def test_preserves_statistical_branches_and_browser_offsets(self):
        response = self.detect()
        self.assertEqual(response.status_code, 200)
        data = response.json()["data"]
        self.assertEqual(data["estimation"]["interval"], [0.1, 0.4])
        self.assertFalse(data["decision"]["flag"])
        self.assertNotIn("ok", data)
        self.assertEqual(data["offsetEncoding"], "utf-16")
        unit = data["units"][0]
        encoded = data["text"].encode("utf-16-le")
        self.assertEqual(encoded[unit["start"] * 2:unit["end"] * 2].decode("utf-16-le"), "hello")
        self.assertIn("analyzedAt", data)

    def test_input_validation_and_short_document_have_stable_errors(self):
        for text in ("short", "   "):
            self.assertEqual(self.detect(text).json()["code"], "AI_TEXT_LENGTH_INVALID")
        for payload in ({"text": ""}, {"text": "x", "nodeId": "n1"},
                        {"text": "x", "projectId": "../bad"}, {"text": "x", "unknown": 1},
                        {"text": "x" * 200001}):
            response = self.client.post("/api/ai/detect", json=payload, headers=bearer())
            self.assertEqual(response.status_code, 400)
            self.assertNotIn("input", str(response.json()))

    def test_latex_request_extracts_prose_before_scoring(self):
        self.detector.analyze = Mock(wraps=self.detector.analyze)
        source = r"""\documentclass{article}
\title{Hidden title}\begin{document}
The \textbf{important \emph{finding}} remains visible. % PRIVATE_COMMENT
The next statement cites evidence \citep{PRIVATE_CITATION} and removes $SECRET_MATH$.
\begin{table}PRIVATE_TABLE\end{table}
\input{../private-file}\include{other-chapter}
\end{document}"""
        response = self.detect(source, sourceFormat="latex")
        self.assertEqual(response.status_code, 200, response.text)
        scored = self.detector.analyze.call_args.args[0]
        self.assertIn("important finding", scored)
        for hidden in ("Hidden title", "PRIVATE_COMMENT", "PRIVATE_CITATION", "SECRET_MATH", "PRIVATE_TABLE", "private-file", "other-chapter"):
            self.assertNotIn(hidden, scored)
        self.assertEqual(response.json()["data"]["input"], {"format": "latex"})
        self.assertTrue(response.json()["data"]["warnings"])

    def test_source_format_validation_and_malformed_latex(self):
        self.assertEqual(self.detect(sourceFormat="html").status_code, 400)
        self.assertEqual(self.detect(r"\textbf{unfinished", sourceFormat="latex").status_code, 400)
        self.assertEqual(self.detect().json()["data"]["input"], {"format": "text"})

    def test_file_metadata_and_scanned_pdf_error(self):
        from pypdf import PdfWriter
        stream = io.BytesIO()
        writer = PdfWriter()
        writer.add_blank_page(width=200, height=200)
        writer.write(stream)
        response = self.client.post("/api/ai/detect-file", files={"file": ("scan.pdf", stream.getvalue())}, headers=bearer())
        self.assertEqual(response.status_code, 422)
        self.assertIn("OCR", response.json()["message"])
        response = self.client.post("/api/ai/detect-file", files={"file": ("paper.txt", b"test content")}, headers=bearer())
        self.assertEqual(response.json()["data"]["input"], {"format": "txt", "filename": "paper.txt"})

    def test_project_denial_happens_before_inference(self):
        async def deny(*_args):
            raise ApiError(403, "PROJECT_FORBIDDEN", "Not allowed")
        self.project.check = deny
        response = self.detect(projectId="project-1")
        self.assertEqual(response.status_code, 403)

    def test_upload_validation(self):
        cases = [("broken.pdf", b"not pdf", 400), ("test.exe", b"test", 400),
                 ("test.txt", b"\xff\xfe", 400), ("test.txt", b"", 422),
                 ("test.txt", b"readable text", 200)]
        for filename, data, status in cases:
            with self.subTest(filename=filename, data=data):
                response = self.client.post("/api/ai/detect-file", files={"file": (filename, data)}, headers=bearer())
                self.assertEqual(response.status_code, status, response.text)
        response = self.client.post("/api/ai/detect-file", files={"file": ("test.txt", b"text")},
                                    data={"nodeId": "node-1"}, headers=bearer())
        self.assertEqual(response.status_code, 400)

    def test_chunked_body_and_file_size_limits(self):
        app = create_app(replace(SETTINGS, max_upload_bytes=4), self.factory, self.project)
        with TestClient(app) as client:
            response = client.post("/api/ai/detect-file", files={"file": ("test.txt", b"12345")}, headers=bearer())
            self.assertEqual(response.status_code, 413)
            chunks = (b"x" * 100000 for _ in range(12))
            response = client.post("/api/ai/detect", content=chunks, headers=bearer())
            self.assertEqual(response.status_code, 413)

    def test_unimplemented_capabilities_remain_explicitly_unavailable(self):
        for path in ("review", "plagiarism", "guideline", "references", "figures"):
            response = self.client.post("/api/research/" + path, headers=bearer())
            self.assertEqual(response.status_code, 503)
            self.assertEqual(response.json()["code"], "DEPENDENCY_UNAVAILABLE")
        self.assertEqual(self.client.post("/api/ai/unknown", headers=bearer()).status_code, 404)

    def test_concurrent_scan_is_rejected_without_blocking_health(self):
        entered, release = threading.Event(), threading.Event()
        original = self.detector.analyze

        def slow(*args, **kwargs):
            entered.set()
            if not release.wait(3):
                raise RuntimeError("Test timed out")
            return original(*args, **kwargs)

        self.detector.analyze = slow
        with ThreadPoolExecutor() as executor:
            pending = executor.submit(self.detect)
            try:
                self.assertTrue(entered.wait(2))
                self.assertEqual(self.client.get("/health").status_code, 200)
                response = self.detect()
                self.assertEqual(response.status_code, 429)
                self.assertEqual(response.json()["code"], "AI_BUSY")
                self.assertEqual(response.headers["retry-after"], "1")
            finally:
                release.set()
            self.assertEqual(pending.result().status_code, 200)

    def test_inference_failure_is_sanitized_and_releases_slot(self):
        original = self.detector.analyze
        self.detector.analyze = Mock(side_effect=RuntimeError("secret local path"))
        with self.assertLogs("ai_service.detection.service", level="ERROR"):
            response = self.detect()
        self.assertEqual(response.status_code, 503)
        self.assertNotIn("secret", response.text)
        self.detector.analyze = original
        self.assertEqual(self.detect().status_code, 200)

    def test_startup_failure_does_not_claim_readiness(self):
        factory = Mock(side_effect=RuntimeError("model cannot load"))
        app = create_app(SETTINGS, factory, self.project)
        with self.assertRaisesRegex(RuntimeError, "model cannot load"):
            with TestClient(app):
                pass
        self.assertFalse(app.state.ready)


class ProjectAccessTests(unittest.IsolatedAsyncioTestCase):
    async def test_membership_roles_state_and_node_scope(self):
        for role, status, expected in (("owner", "active", None), ("editor", "active", None),
                                       ("viewer", "active", 403), ("admin", "active", 403),
                                       ("owner", "trashed", 409)):
            calls = []

            def handler(request):
                calls.append(request)
                if "/members/" in str(request.url):
                    self.assertEqual(request.headers["X-Internal-Token"], SETTINGS.internal_token)
                    return httpx.Response(200, json={"role": role, "status": status})
                self.assertEqual(request.headers["Authorization"], "Bearer forwarded")
                return httpx.Response(200, json={})

            async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
                access = ProjectAccess(SETTINGS, client)
                if expected:
                    with self.assertRaises(ApiError) as caught:
                        await access.check("project-1", "node-1", "user-1", "Bearer forwarded")
                    self.assertEqual(caught.exception.status, expected)
                    self.assertEqual(len(calls), 1)
                else:
                    await access.check("project-1", "node-1", "user-1", "Bearer forwarded")
                    self.assertEqual(calls[-1].url.path, "/api/projects/project-1/files/node-1")

    async def test_missing_membership_foreign_file_and_dependency_failure(self):
        for membership_status, file_status, expected in ((404, 200, 403), (200, 404, 403),
                                                         (500, 200, 503), (200, 500, 503)):
            def handler(request):
                status = membership_status if "/members/" in request.url.path else file_status
                return httpx.Response(status, json={"role": "owner", "status": "active"})
            async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
                with self.assertRaises(ApiError) as caught:
                    await ProjectAccess(SETTINGS, client).check("p1", "n1", "u1", "Bearer forwarded")
                self.assertEqual(caught.exception.status, expected)


if __name__ == "__main__":
    unittest.main()
