from __future__ import annotations

import io
import os

import fitz
import openpyxl
from fastapi.testclient import TestClient

os.environ["DOCUMENT_SERVICE_SECRET"] = "test-internal-secret"

from app.main import app

client = TestClient(app)


def test_health_reports_honest_engines():
    res = client.get("/health")
    assert res.status_code == 200
    body = res.json()
    assert body["engines"]["pymupdf"] is True
    assert body["engines"]["openpyxl"] is True
    assert body["engines"]["pandas"] is True
    assert isinstance(body["ocr_available"], bool)


def test_internal_secret_enforced():
    res = client.post(
        "/extract",
        files={"file": ("sample.csv", b"date,amount\n2025-04-01,100\n", "text/csv")},
    )
    assert res.status_code == 401


def test_digital_pdf_invoice_extraction_with_page_references():
    pdf_doc = fitz.open()
    page = pdf_doc.new_page()
    page.insert_text(
        (50, 72),
        (
            "TAX INVOICE\n"
            "Supplier: Mehta Enterprises Pvt Ltd\n"
            "GSTIN: 27AABCM1234F1Z5\n"
            "Invoice No: INV-2025-089\n"
            "Invoice Date: 15/04/2025\n"
            "Taxable Value: INR 10000.00\n"
            "CGST @ 9%: 900.00\n"
            "SGST @ 9%: 900.00\n"
            "Total Amount: INR 11800.00\n"
        ),
    )
    pdf_bytes = pdf_doc.tobytes()
    pdf_doc.close()

    res = client.post(
        "/extract",
        headers={"X-Internal-Secret": "test-internal-secret"},
        files={"file": ("tax_invoice.pdf", pdf_bytes, "application/pdf")},
    )
    assert res.status_code == 200
    data = res.json()
    assert data["documentType"] == "TAX_INVOICE"
    assert data["engineUsed"] == "pymupdf"
    fields = {f["fieldKey"]: f for f in data["extractedFields"]}
    assert fields["invoice_number"]["value"] == "INV-2025-089"
    assert fields["invoice_number"]["sourceReference"] == "Page 1"
    assert fields["gstin"]["value"] == "27AABCM1234F1Z5"
    assert fields["taxable_value"]["value"] == 10000.0
    assert fields["cgst"]["value"] == 900.0
    assert fields["sgst"]["value"] == 900.0
    assert fields["total_amount"]["value"] == 11800.0


def test_xlsx_extraction_includes_cell_references():
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = "Purchases"
    ws.append(["Invoice No", "Invoice Date", "GSTIN", "Vendor", "Taxable Value", "CGST", "SGST", "Total"])
    ws.append(["PUR-101", "2025-04-10", "24AAACZ1234A1Z5", "Alpha Steel", 5000, 450, 450, 5900])
    buf = io.BytesIO()
    wb.save(buf)

    res = client.post(
        "/extract",
        headers={"X-Internal-Secret": "test-internal-secret"},
        files={
            "file": (
                "purchases.xlsx",
                buf.getvalue(),
                "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            )
        },
    )
    assert res.status_code == 200
    data = res.json()
    assert data["engineUsed"] == "openpyxl"
    assert len(data["tabularRows"]) == 1
    fields = {f["fieldKey"]: f for f in data["extractedFields"]}
    assert fields["invoice_number"]["value"] == "PUR-101"
    assert fields["invoice_number"]["sourceReference"] == "Purchases!A2"
    assert fields["total_amount"]["value"] == 5900


def test_csv_and_malformed_and_encrypted_pdf_handling():
    # CSV extraction
    csv_res = client.post(
        "/extract",
        headers={"X-Internal-Secret": "test-internal-secret"},
        files={"file": ("bank.csv", b"date,narration,debit,credit,balance\n2025-04-02,NEFT,0,50000,150000\n", "text/csv")},
    )
    assert csv_res.status_code == 200
    assert csv_res.json()["engineUsed"] == "pandas"
    assert len(csv_res.json()["tabularRows"]) == 1

    # Malformed PDF handled cleanly without 500
    bad_pdf = client.post(
        "/extract",
        headers={"X-Internal-Secret": "test-internal-secret"},
        files={"file": ("corrupt.pdf", b"%PDF-1.4\ncorrupted-junk", "application/pdf")},
    )
    assert bad_pdf.status_code == 200
    assert bad_pdf.json()["processingStatus"] == "FAILED"

    # Encrypted PDF handled cleanly
    pdf_doc = fitz.open()
    p = pdf_doc.new_page()
    p.insert_text((50, 50), "Confidential")
    enc_bytes = pdf_doc.tobytes(encryption=fitz.PDF_ENCRYPT_AES_256, user_pw="secret", owner_pw="owner")
    pdf_doc.close()

    enc_res = client.post(
        "/extract",
        headers={"X-Internal-Secret": "test-internal-secret"},
        files={"file": ("locked.pdf", enc_bytes, "application/pdf")},
    )
    assert enc_res.status_code == 200
    assert enc_res.json()["processingStatus"] == "ENCRYPTED_OR_UNREADABLE"
