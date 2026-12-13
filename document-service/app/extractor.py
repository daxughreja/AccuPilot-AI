from __future__ import annotations

import io
import os
import re
from typing import Any, Optional

import fitz  # PyMuPDF
import openpyxl
import pandas as pd
from PIL import Image, UnidentifiedImageError

from .ocr import detect_tesseract_runtime, run_ocr_on_image

GSTIN_REGEX = re.compile(r"\b(\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z])\b")
INVOICE_NO_REGEX = re.compile(
    r"(?:invoice\s*(?:no\.?|number|#)|inv\s*(?:no\.?|#))\s*[:\-]?\s*([A-Z0-9][A-Z0-9/\-]{1,30})",
    re.IGNORECASE,
)
DATE_REGEX = re.compile(
    r"(?:invoice\s*date|bill\s*date|date)\s*[:\-]?\s*(\d{4}-\d{2}-\d{2}|\d{1,2}[/\-]\d{1,2}[/\-]\d{2,4}|\d{1,2}\s+[A-Za-z]{3,9}\s+\d{4})",
    re.IGNORECASE,
)
VENDOR_REGEX = re.compile(
    r"(?:supplier|vendor|from|billed\s*by|party\s*name|customer|billed\s*to)\s*[:\-]\s*([^\n\r,;]{2,100})",
    re.IGNORECASE,
)


def _extract_labeled_amount(text: str, label_pattern: str) -> Optional[float]:
    pattern = re.compile(
        rf"(?:{label_pattern})\s*[:\-]?\s*(?:INR|Rs\.?|₹)?\s*([0-9,]+\.?\d*)",
        re.IGNORECASE,
    )
    match = pattern.search(text)
    if not match:
        return None
    raw = match.group(1).replace(",", "")
    try:
        return round(float(raw), 2)
    except ValueError:
        return None


def _classify_document(text: str, filename: str) -> str:
    combined = f"{filename} {text[:2000]}".lower()
    if "bank statement" in combined or ("debit" in combined and "credit" in combined and "balance" in combined):
        return "BANK_STATEMENT"
    if "gstr" in combined or "gst return" in combined:
        return "GST_RETURN"
    if "purchase register" in combined:
        return "PURCHASE_REGISTER"
    if "sales register" in combined:
        return "SALES_REGISTER"
    if "tax invoice" in combined or "invoice no" in combined or "gstin" in combined:
        return "TAX_INVOICE"
    if "trial balance" in combined:
        return "TRIAL_BALANCE"
    return "GENERAL_FINANCIAL"


def _make_field(
    field_key: str,
    label: str,
    value: Any,
    source_document: str,
    source_reference: Optional[str],
    confidence: float,
) -> dict[str, Any]:
    if value is None or value == "":
        status = "MISSING_OR_UNREADABLE"
    elif confidence < 0.75:
        status = "NEEDS_REVIEW"
    else:
        status = "PENDING_VERIFICATION"

    return {
        "fieldKey": field_key,
        "label": label,
        "value": value,
        "sourceDocument": source_document,
        "sourceReference": source_reference,
        "confidence": round(confidence, 3),
        "verificationStatus": status,
    }


def _extract_fields_from_text_pages(
    pages: list[tuple[str, str, float]],
    source_document: str,
) -> list[dict[str, Any]]:
    """Extract financial fields with exact page references; never invent missing values."""
    fields: list[dict[str, Any]] = []
    found_keys: set[str] = set()

    def add_once(
        key: str,
        label: str,
        value: Any,
        ref: str,
        conf: float,
    ) -> None:
        if key in found_keys or value is None:
            return
        found_keys.add(key)
        fields.append(_make_field(key, label, value, source_document, ref, conf))

    for ref, text, base_conf in pages:
        if not text.strip():
            continue

        inv_match = INVOICE_NO_REGEX.search(text)
        if inv_match:
            add_once("invoice_number", "Invoice Number", inv_match.group(1).strip(), ref, 0.9 * base_conf)

        date_match = DATE_REGEX.search(text)
        if date_match:
            add_once("invoice_date", "Invoice / Transaction Date", date_match.group(1).strip(), ref, 0.88 * base_conf)

        gstin_match = GSTIN_REGEX.search(text.upper())
        if gstin_match:
            add_once("gstin", "GSTIN", gstin_match.group(1), ref, 0.94 * base_conf)

        vendor_match = VENDOR_REGEX.search(text)
        if vendor_match:
            add_once(
                "party_name",
                "Vendor / Customer Name",
                vendor_match.group(1).strip(),
                ref,
                0.8 * base_conf,
            )

        taxable = _extract_labeled_amount(text, r"taxable\s*(?:value|amount)|sub\s*total")
        if taxable is not None:
            add_once("taxable_value", "Taxable Value", taxable, ref, 0.9 * base_conf)

        cgst = _extract_labeled_amount(text, r"cgst(?:\s*@\s*\d+%?)?")
        if cgst is not None:
            add_once("cgst", "CGST", cgst, ref, 0.9 * base_conf)

        sgst = _extract_labeled_amount(text, r"sgst(?:\s*@\s*\d+%?)?")
        if sgst is not None:
            add_once("sgst", "SGST", sgst, ref, 0.9 * base_conf)

        igst = _extract_labeled_amount(text, r"igst(?:\s*@\s*\d+%?)?")
        if igst is not None:
            add_once("igst", "IGST", igst, ref, 0.9 * base_conf)

        total = _extract_labeled_amount(text, r"(?:grand\s*total|invoice\s*total|total\s*amount|total)")
        if total is not None:
            add_once("total_amount", "Total Amount", total, ref, 0.91 * base_conf)

    # Mark key expected invoice fields if document looks like an invoice and fields are missing
    full_text = "\n".join(p[1] for p in pages)
    if _classify_document(full_text, source_document) == "TAX_INVOICE":
        expected = [
            ("invoice_number", "Invoice Number"),
            ("invoice_date", "Invoice / Transaction Date"),
            ("gstin", "GSTIN"),
            ("taxable_value", "Taxable Value"),
            ("total_amount", "Total Amount"),
        ]
        for key, label in expected:
            if key not in found_keys:
                fields.append(_make_field(key, label, None, source_document, None, 0.0))

    return fields


def _extract_tabular_records(
    headers: list[str],
    rows: list[list[Any]],
    sheet_label: str,
    source_document: str,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]], list[str]]:
    warnings: list[str] = []
    fields: list[dict[str, Any]] = []
    tabular_rows: list[dict[str, Any]] = []

    normalized_headers = [str(h or "").strip().lower() for h in headers]
    col_letter = lambda idx: openpyxl.utils.get_column_letter(idx + 1)

    for row_offset, raw_row in enumerate(rows[:500]):
        excel_row_num = row_offset + 2
        row_obj: dict[str, Any] = {"_sourceReference": f"{sheet_label}!Row{excel_row_num}"}
        has_any_val = False
        for col_idx, header in enumerate(normalized_headers):
            if not header:
                continue
            val = raw_row[col_idx] if col_idx < len(raw_row) else None
            if pd.isna(val) if isinstance(val, float) else val is None:
                val = None
            if val is not None and str(val).strip() != "":
                has_any_val = True
                row_obj[header] = val.item() if hasattr(val, "item") else val
        if has_any_val:
            tabular_rows.append(row_obj)

    # Map first populated financial fields for verification summary
    alias_map = [
        ("invoice_number", "Invoice Number", ["invoice no", "invoice_no", "invoice_number", "inv no", "bill no"]),
        ("invoice_date", "Invoice / Transaction Date", ["date", "invoice date", "invoice_date", "tx date", "transaction date"]),
        ("gstin", "GSTIN", ["gstin", "vendor gstin", "party gstin", "gst_no"]),
        ("party_name", "Vendor / Customer Name", ["vendor", "supplier", "customer", "party", "party name", "narration", "description"]),
        ("taxable_value", "Taxable Value", ["taxable value", "taxable_value", "taxable", "base amount"]),
        ("cgst", "CGST", ["cgst"]),
        ("sgst", "SGST", ["sgst"]),
        ("igst", "IGST", ["igst"]),
        ("total_amount", "Total Amount", ["total", "total amount", "total_amount", "amount", "grand total"]),
    ]

    for field_key, label, aliases in alias_map:
        col_idx = next((i for i, h in enumerate(normalized_headers) if h in aliases), None)
        if col_idx is None:
            continue
        for row_offset, raw_row in enumerate(rows[:50]):
            val = raw_row[col_idx] if col_idx < len(raw_row) else None
            if val is not None and not (isinstance(val, float) and pd.isna(val)) and str(val).strip() != "":
                if hasattr(val, "item"):
                    clean_val = val.item()
                elif isinstance(val, (int, float)):
                    clean_val = val
                else:
                    clean_val = str(val).strip()
                cell_ref = f"{sheet_label}!{col_letter(col_idx)}{row_offset + 2}"
                fields.append(_make_field(field_key, label, clean_val, source_document, cell_ref, 0.92))
                break

    if len(rows) > 500:
        warnings.append(f"Tabular preview truncated to first 500 rows (total rows: {len(rows)})")

    return fields, tabular_rows, warnings


def process_document_bytes(
    file_bytes: bytes,
    filename: str,
) -> dict[str, Any]:
    ext = os.path.splitext(filename)[1].lower().lstrip(".")
    ocr_status = detect_tesseract_runtime()
    warnings: list[str] = []

    if ext == "pdf":
        try:
            doc = fitz.open(stream=file_bytes, filetype="pdf")
        except Exception as exc:
            return {
                "documentType": "UNREADABLE",
                "engineUsed": "pymupdf",
                "ocrAvailable": ocr_status.available,
                "processingStatus": "FAILED",
                "overallConfidence": 0.0,
                "warnings": [f"Malformed or corrupted PDF: {exc}"],
                "extractedFields": [],
                "tabularRows": [],
                "textPreview": "",
            }

        try:
            if doc.is_encrypted:
                return {
                    "documentType": "ENCRYPTED_PDF",
                    "engineUsed": "pymupdf",
                    "ocrAvailable": ocr_status.available,
                    "processingStatus": "ENCRYPTED_OR_UNREADABLE",
                    "overallConfidence": 0.0,
                    "warnings": ["PDF is password-protected/encrypted; manual decryption required."],
                    "extractedFields": [],
                    "tabularRows": [],
                    "textPreview": "",
                }

            pages: list[tuple[str, str, float]] = []
            used_ocr = False
            ocr_missing_for_scanned = False

            for idx, page in enumerate(doc):
                ref = f"Page {idx + 1}"
                txt = (page.get_text("text") or "").strip()
                if txt:
                    pages.append((ref, txt, 0.96))
                else:
                    # Scanned page: attempt OCR via Tesseract if available
                    if ocr_status.available:
                        pix = page.get_pixmap(dpi=200)
                        img = Image.open(io.BytesIO(pix.tobytes("png")))
                        ocr_txt, ocr_conf, _ = run_ocr_on_image(img)
                        used_ocr = True
                        if ocr_txt.strip():
                            pages.append((ref, ocr_txt, max(0.3, ocr_conf)))
                        else:
                            warnings.append(f"{ref}: OCR returned no readable text")
                    else:
                        ocr_missing_for_scanned = True

            if ocr_missing_for_scanned and not pages:
                return {
                    "documentType": "SCANNED_PDF",
                    "engineUsed": "unavailable",
                    "ocrAvailable": False,
                    "processingStatus": "OCR_UNAVAILABLE",
                    "overallConfidence": 0.0,
                    "warnings": [
                        "Scanned PDF has no embedded text and Tesseract OCR binary is not installed. Manual verification required."
                    ],
                    "extractedFields": [],
                    "tabularRows": [],
                    "textPreview": "",
                }

            if ocr_missing_for_scanned:
                warnings.append(
                    "Some PDF pages appear scanned with no embedded text; Tesseract OCR is not installed."
                )

            combined_text = "\n".join(p[1] for p in pages)
            fields = _extract_fields_from_text_pages(pages, filename)
            confs = [f["confidence"] for f in fields if f["value"] is not None]
            overall_conf = round(sum(confs) / len(confs), 3) if confs else (0.85 if combined_text else 0.0)

            return {
                "documentType": _classify_document(combined_text, filename),
                "engineUsed": "tesseract" if used_ocr else "pymupdf",
                "ocrAvailable": ocr_status.available,
                "processingStatus": "COMPLETED",
                "overallConfidence": overall_conf,
                "warnings": warnings,
                "extractedFields": fields,
                "tabularRows": [],
                "textPreview": combined_text[:2000],
            }
        finally:
            doc.close()

    if ext in ("jpg", "jpeg", "png"):
        try:
            img = Image.open(io.BytesIO(file_bytes))
            img.verify()
            img = Image.open(io.BytesIO(file_bytes))
        except (UnidentifiedImageError, Exception) as exc:
            return {
                "documentType": "UNREADABLE",
                "engineUsed": "pillow",
                "ocrAvailable": ocr_status.available,
                "processingStatus": "FAILED",
                "overallConfidence": 0.0,
                "warnings": [f"Malformed or unreadable image: {exc}"],
                "extractedFields": [],
                "tabularRows": [],
                "textPreview": "",
            }

        if not ocr_status.available:
            return {
                "documentType": "SCANNED_IMAGE",
                "engineUsed": "unavailable",
                "ocrAvailable": False,
                "processingStatus": "OCR_UNAVAILABLE",
                "overallConfidence": 0.0,
                "warnings": [
                    "Tesseract OCR binary is not installed; image financial text could not be extracted. Manual review required."
                ],
                "extractedFields": [],
                "tabularRows": [],
                "textPreview": "",
            }

        ocr_txt, ocr_conf, _ = run_ocr_on_image(img)
        fields = _extract_fields_from_text_pages([("Image Page 1", ocr_txt, max(0.3, ocr_conf))], filename)
        return {
            "documentType": _classify_document(ocr_txt, filename),
            "engineUsed": "tesseract",
            "ocrAvailable": True,
            "processingStatus": "COMPLETED",
            "overallConfidence": ocr_conf,
            "warnings": warnings,
            "extractedFields": fields,
            "tabularRows": [],
            "textPreview": ocr_txt[:2000],
        }

    if ext == "xlsx":
        try:
            wb = openpyxl.load_workbook(io.BytesIO(file_bytes), data_only=True, read_only=True)
        except Exception as exc:
            return {
                "documentType": "UNREADABLE",
                "engineUsed": "openpyxl",
                "ocrAvailable": ocr_status.available,
                "processingStatus": "FAILED",
                "overallConfidence": 0.0,
                "warnings": [f"Malformed XLSX workbook: {exc}"],
                "extractedFields": [],
                "tabularRows": [],
                "textPreview": "",
            }

        try:
            all_fields: list[dict[str, Any]] = []
            all_rows: list[dict[str, Any]] = []
            for sheet_name in wb.sheetnames:
                ws = wb[sheet_name]
                rows_iter = ws.iter_rows(values_only=True)
                header_row = next(rows_iter, None)
                if not header_row:
                    continue
                headers = [str(c) if c is not None else "" for c in header_row]
                data_rows = [list(r) for r in rows_iter]
                f_list, t_rows, w_list = _extract_tabular_records(headers, data_rows, sheet_name, filename)
                all_fields.extend(f_list)
                all_rows.extend(t_rows)
                warnings.extend(w_list)

            header_text = " ".join(str(k) for r in all_rows[:5] for k in r.keys())
            confs = [f["confidence"] for f in all_fields if f["value"] is not None]
            return {
                "documentType": _classify_document(header_text, filename),
                "engineUsed": "openpyxl",
                "ocrAvailable": ocr_status.available,
                "processingStatus": "COMPLETED",
                "overallConfidence": round(sum(confs) / len(confs), 3) if confs else 0.85,
                "warnings": warnings,
                "extractedFields": all_fields,
                "tabularRows": all_rows[:500],
                "textPreview": header_text[:1000],
            }
        finally:
            wb.close()

    if ext == "csv":
        try:
            df = pd.read_csv(io.BytesIO(file_bytes))
        except Exception as exc:
            return {
                "documentType": "UNREADABLE",
                "engineUsed": "pandas",
                "ocrAvailable": ocr_status.available,
                "processingStatus": "FAILED",
                "overallConfidence": 0.0,
                "warnings": [f"Malformed CSV file: {exc}"],
                "extractedFields": [],
                "tabularRows": [],
                "textPreview": "",
            }

        headers = [str(c) for c in df.columns.tolist()]
        data_rows = df.values.tolist()
        fields, tabular_rows, w_list = _extract_tabular_records(headers, data_rows, "CSV", filename)
        warnings.extend(w_list)
        header_text = " ".join(headers)
        confs = [f["confidence"] for f in fields if f["value"] is not None]
        return {
            "documentType": _classify_document(header_text, filename),
            "engineUsed": "pandas",
            "ocrAvailable": ocr_status.available,
            "processingStatus": "COMPLETED",
            "overallConfidence": round(sum(confs) / len(confs), 3) if confs else 0.88,
            "warnings": warnings,
            "extractedFields": fields,
            "tabularRows": tabular_rows[:500],
            "textPreview": df.head(5).to_string()[:1000],
        }

    return {
        "documentType": "UNSUPPORTED",
        "engineUsed": "unavailable",
        "ocrAvailable": ocr_status.available,
        "processingStatus": "FAILED",
        "overallConfidence": 0.0,
        "warnings": [f"Unsupported file extension: .{ext}"],
        "extractedFields": [],
        "tabularRows": [],
        "textPreview": "",
    }
