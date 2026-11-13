import os
import unittest
from unittest.mock import patch

from ai_service.config import Settings


class ConfigTests(unittest.TestCase):
    def test_container_layout_accepts_explicit_model_mounts(self):
        environment = {
            "JWT_ACCESS_SECRET": "test-access-secret-at-least-thirty-two-characters",
            "JWT_ISSUER": "test-issuer", "JWT_AUDIENCE": "test-audience",
            "PROJECT_SERVICE_URL": "http://project-service:3002",
            "INTERNAL_API_TOKEN": "test-internal-secret-at-least-thirty-two-characters",
            "AI_MODEL_DIR": "/models/aprime_deberta",
            "AI_CALIBRATION_PATH": "/calibration/rivf_layer.json",
        }
        with patch.dict(os.environ, environment, clear=True), patch("ai_service.config.__file__", "/app/ai_service/config.py"):
            settings = Settings.from_env()
        self.assertEqual(settings.model_dir, "/models/aprime_deberta")
        self.assertEqual(settings.calibration_path, "/calibration/rivf_layer.json")


if __name__ == "__main__":
    unittest.main()
