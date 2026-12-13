from __future__ import annotations

import hmac
import os
from typing import Optional

from fastapi import FastAPI, File, Header, HTTPException, UploadFile

from .extractor import process_document_bytes
from .ocr import detect_tesseract_runtime

MAX_FILE_SIZE_MB = float(os.getenv("MAX_FILE_SIZE_MB", "25"))
MAX_BYTES = int(MAX_FILE_SIZE_MB * 1024 * 1024)


def get_internal_secret() -> str:
    return os.getenv("DOCUMENT_SERVICE_SECRET", "")


app = FastAPI(title="AccuPilot AI Document Service", version="0.1.0")


@app.get("/health")
def health():
    ocr_status = detect_tesseract_runtime()
    return {
        "status": "ok",
        "service": "accupilot-document-service",
        "ocr_available": ocr_status.available,
        "tesseract_version": ocr_status.version,
        "ocr_reason": ocr_status.reason,
        "engines": {
            "pymupdf": True,
            "openpyxl": True,
            "pandas": True,
            "tesseract": ocr_status.available,
        },
    }


@app.post("/extract")
async def extract_document(
    file: UploadFile = File(...),
    x_internal_secret: Optional[str] = Header(default=None),
):
    expected_secret = get_internal_secret()
    if expected_secret:
        if not x_internal_secret or not hmac.compare_digest(x_internal_secret, expected_secret):
            raise HTTPException(status_code=401, detail="Invalid internal service secret")

    filename = os.path.basename(file.filename or "document")
    content = await file.read()
    if len(content) == 0:
        raise HTTPException(status_code=400, detail="Uploaded file is empty")
    if len(content) > MAX_BYTES:
        raise HTTPException(status_code=413, detail="Uploaded file exceeds size limit")

    return process_document_bytes(content, filename)
