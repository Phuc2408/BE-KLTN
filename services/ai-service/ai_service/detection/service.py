import logging
import threading
from contextlib import contextmanager
from datetime import datetime, timezone

from ..errors import ApiError

logger = logging.getLogger(__name__)


class DetectionService:
    def __init__(self, detector):
        self.detector = detector
        self.lock = threading.Lock()

    @contextmanager
    def slot(self):
        if not self.lock.acquire(blocking=False):
            raise ApiError(429, "AI_BUSY", "Detector is busy; try again shortly")
        try:
            yield
        finally:
            self.lock.release()

    def analyze(self, text, warnings=(), source_format="text"):
        with self.slot():
            if source_format == "latex":
                from .latex import latex_to_prose
                text, extracted_warnings = latex_to_prose(text)
                warnings = [*warnings, *extracted_warnings]
            return self._analyze(text, warnings, {"format": source_format})

    def _analyze(self, text, warnings=(), input_info=None):
        try:
            result = self.detector.analyze(text, extra_warnings=warnings)
            if not result.get("ok"):
                raise ApiError(422, "AI_TEXT_LENGTH_INVALID", result["error"])
            result = dict(result)
            result.pop("ok", None)
            # Offsets describe the returned normalized text, in browser UTF-16 units.
            normalized = result["text"]
            offsets = [0]
            for character in normalized:
                offsets.append(offsets[-1] + (2 if ord(character) > 0xFFFF else 1))
            for unit in result["units"]:
                unit["start"], unit["end"] = offsets[unit["start"]], offsets[unit["end"]]
            result["offsetEncoding"] = "utf-16"
            result["input"] = input_info or {"format": "text"}
            result["analyzedAt"] = datetime.now(timezone.utc).isoformat()
            return {"success": True, "message": "AI detection completed", "data": result}
        except ApiError:
            raise
        except Exception:
            logger.exception("AI inference failed")
            raise ApiError(503, "DEPENDENCY_UNAVAILABLE", "AI detector is temporarily unavailable") from None

    def analyze_file(self, data, filename):
        with self.slot():
            return self._analyze_file(data, filename)

    def _analyze_file(self, data, filename):
        if filename.lower().endswith(".pdf"):
            from .engine.pdf import pdf_to_text
            try:
                text, warnings = pdf_to_text(data)
            except Exception:
                raise ApiError(400, "VALIDATION_FAILED", "PDF is invalid, encrypted, or unreadable") from None
        else:
            try:
                text, warnings = data.decode("utf-8-sig"), []
            except UnicodeDecodeError:
                raise ApiError(400, "VALIDATION_FAILED", "Text files must use UTF-8 encoding") from None
        if not text.strip():
            raise ApiError(422, "AI_TEXT_LENGTH_INVALID", "No readable text was found; scanned PDFs require OCR")
        return self._analyze(text, warnings, {"format": "pdf" if filename.lower().endswith(".pdf") else "txt", "filename": filename})


def load_detector(settings):
    from .engine.pipeline import Detector
    return Detector(model_dir=settings.model_dir, calib_path=settings.calibration_path,
                    device=settings.device, batch_size=settings.batch_size,
                    vram_fraction=settings.vram_fraction or None)
