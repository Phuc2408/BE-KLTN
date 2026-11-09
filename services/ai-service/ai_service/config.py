import os
from dataclasses import dataclass
from pathlib import Path


@dataclass(frozen=True)
class Settings:
    jwt_secret: str
    jwt_issuer: str
    jwt_audience: str
    project_url: str
    internal_token: str
    model_dir: str
    calibration_path: str
    device: str = "cpu"
    batch_size: int = 4
    vram_fraction: float = 0.5
    max_upload_bytes: int = 20 * 1024 * 1024

    @classmethod
    def from_env(cls):
        def required(name):
            value = os.environ.get(name, "").strip()
            if not value:
                raise ValueError(f"{name} is required")
            return value

        service_directory = Path(__file__).resolve().parent.parent
        package = service_directory.parent.parent / "demo_package"
        settings = cls(
            jwt_secret=required("JWT_ACCESS_SECRET"),
            jwt_issuer=required("JWT_ISSUER"),
            jwt_audience=required("JWT_AUDIENCE"),
            project_url=required("PROJECT_SERVICE_URL").rstrip("/"),
            internal_token=required("INTERNAL_API_TOKEN"),
            model_dir=os.environ.get("AI_MODEL_DIR", str(package / "model/aprime_deberta")),
            calibration_path=os.environ.get("AI_CALIBRATION_PATH", str(package / "calibration/rivf_layer.json")),
            device=os.environ.get("AI_DEVICE", "cpu"),
            batch_size=int(os.environ.get("AI_BATCH_SIZE", "4")),
            vram_fraction=float(os.environ.get("AI_VRAM_FRACTION", "0.5")),
            max_upload_bytes=int(os.environ.get("AI_MAX_UPLOAD_MB", "20")) * 1024 * 1024,
        )
        if len(settings.jwt_secret) < 32 or len(settings.internal_token) < 32:
            raise ValueError("Service secrets must contain at least 32 characters")
        if settings.device not in {"cpu", "cuda"} or settings.batch_size < 1:
            raise ValueError("AI_DEVICE must be cpu/cuda and AI_BATCH_SIZE must be positive")
        if not 0 <= settings.vram_fraction <= 1 or settings.max_upload_bytes < 1:
            raise ValueError("Invalid AI memory or upload limit")
        return settings
