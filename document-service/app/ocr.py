from __future__ import annotations

import os
import shutil
from dataclasses import dataclass
from typing import Optional

from PIL import Image
import pytesseract


@dataclass(frozen=True)
class OcrRuntimeStatus:
    available: bool
    binary_path: Optional[str]
    version: Optional[str]
    reason: Optional[str] = None


def detect_tesseract_runtime() -> OcrRuntimeStatus:
    """Detect whether Tesseract OCR binary is genuinely installed and runnable."""
    candidate = shutil.which("tesseract")
    if not candidate:
        win_default = r"C:\Program Files\Tesseract-OCR\tesseract.exe"
        if os.path.isfile(win_default):
            candidate = win_default

    if not candidate:
        return OcrRuntimeStatus(
            available=False,
            binary_path=None,
            version=None,
            reason="Tesseract OCR binary not found in PATH or default install location",
        )

    pytesseract.pytesseract.tesseract_cmd = candidate
    try:
        version = str(pytesseract.get_tesseract_version())
        return OcrRuntimeStatus(available=True, binary_path=candidate, version=version)
    except Exception as exc:  # pragma: no cover - runtime binary failure
        return OcrRuntimeStatus(
            available=False,
            binary_path=candidate,
            version=None,
            reason=f"Tesseract binary present but failed version check: {exc}",
        )


def run_ocr_on_image(image: Image.Image) -> tuple[str, float, OcrRuntimeStatus]:
    """Run OCR on a PIL Image only if Tesseract is installed; never invent text."""
    status = detect_tesseract_runtime()
    if not status.available:
        return "", 0.0, status

    data = pytesseract.image_to_data(image, output_type=pytesseract.Output.DICT)
    words: list[str] = []
    confs: list[float] = []
    for text, conf in zip(data.get("text", []), data.get("conf", [])):
        cleaned = (text or "").strip()
        if cleaned:
            words.append(cleaned)
        try:
            c_val = float(conf)
            if c_val >= 0:
                confs.append(c_val / 100.0)
        except (TypeError, ValueError):
            continue

    avg_conf = round(sum(confs) / len(confs), 3) if confs else 0.0
    return " ".join(words), avg_conf, status
