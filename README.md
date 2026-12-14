# AccuPilot AI

**"One Platform. Every CA's Own Office."**

AccuPilot AI is a multi-tenant SaaS platform for Chartered Accountant (CA) offices to automate financial document extraction, accelerate audit preparation towards a 2-day workflow (where scope, document quality, and complexity permit), manage clients and staff with strict least-privilege isolation, and oversee GST, ITR, bank reconciliation, tasks, reminders, compliance calendars, platform subscriptions, and audited break-glass support access.

> **Professional Judgment Notice:** AccuPilot AI accelerates AI-assisted audit preparation and working-paper drafting. It does **not** guarantee statutory audit completion times and never auto-signs statutory reports. A qualified CA must verify findings, exercise professional judgment, and approve final deliverables.

---

## Tech Stack

- **Frontend:** React, Vite, TypeScript, Tailwind CSS, React Router, Lucide React
- **Backend:** Node.js (v24+), Express.js, TypeScript, Mongoose, Zod
- **Database:** MongoDB (Community Server 8.2+ locally)
- **Document Processing:** Python 3.14+, FastAPI, PyMuPDF, openpyxl, pandas, Pillow, Tesseract OCR (optional for scanned OCR)
- **Testing:** Vitest, Supertest, pytest, Playwright

## Prerequisites

- Node.js >= 20 (verified on v24.13.1) & npm
- MongoDB Community Server (8.2 detected locally at `C:\Program Files\MongoDB\Server\8.2\bin\mongod.exe`)
- Python 3.11+ (3.14.3 detected locally)
- Optional: Tesseract OCR (`tesseract` in PATH) for OCR on scanned PDFs/images

## Quick Start & Verification (All Phases 1–8 Implemented)

```bash
cp .env.example .env
npm install
npm --workspace=shared run build
npm run typecheck
npm run build:frontend
npm run test:backend
document-service\.venv\Scripts\python.exe -m pytest -c document-service\pytest.ini document-service\tests
npx playwright test
```

### Implemented Modules
- **Phase 1:** Multi-tenant isolation, JWT + refresh rotation/reuse revocation, RBAC + assigned-client authorization, encrypted sensitive fields, immutable audit logs.
- **Phase 2:** Office profile/settings & private logo, employee invites & 23-permission matrix, client search/filter/pagination/archive/restore, React + Tailwind Light/Dark UI.
- **Phase 3:** `multer` 2.x streaming multipart uploads, magic-byte/content validation, private storage, FY/category folders, immutable versioning, archive/soft-delete history, document requests, and isolated Client Portal.
- **Phase 4:** Task management (comments, workload, client visibility), MongoDB-backed durable reminder scheduler with idempotency & retries, honest notification adapters (`NOT_CONFIGURED` vs `SENT`/`DELIVERED`), and user opt-out preferences.
- **Phase 5:** Python FastAPI `document-service` (PyMuPDF, openpyxl, pandas, runtime Tesseract detection), HMAC-authenticated Node integration, confidence scores, page/cell references, and human verification/correction audit history.
- **Phase 6:** Core AI Audit Engine (workspaces, configurable checklists, Bank & GST reconciliations, explainable expense/income risk detection, human finding review, working papers with `.xlsx`/`.pdf` exports, draft reports, 2-day bottleneck tracker, and CA Owner-only sign-off).
- **Phase 7:** Dedicated GST Assistant, ITR Assistant, Standalone Bank Reconciliation, 10 Centralized Reports with `.xlsx`/`.pdf` exports, Compliance Calendar linked to durable reminders, and Scoped AI Assistant (`AI_PROVIDER=unconfigured | local_deterministic | openai`).
- **Phase 8:** Super Admin Platform Dashboard (`/super-admin`, `/api/v1/super-admin/*`), Subscription Plans & Backend Quota/Read-Only Enforcement (`subscriptionService.ts`), Audited Break-Glass Support Access (`/support`, `/api/v1/support-requests/*`), OpenAI HTTP provider with office opt-in gate (`aiExternalEnabled`), Playwright E2E suite, and Final Security Review fixes.

---

## Tesseract OCR Setup (Windows)

AccuPilot AI detects Tesseract OCR dynamically at runtime inside `document-service`:

1. **Install Tesseract on Windows:**
   - Using Winget: `winget install UB-Mannheim.TesseractOCR` (or download installer from UB Mannheim Tesseract builds).
   - Ensure the install folder (typically `C:\Program Files\Tesseract-OCR`) is added to the system `PATH`, then restart your terminal.
2. **Verify OCR Availability:**
   - Run `tesseract --version` in PowerShell.
   - Start `document-service` (`uvicorn app.main:app --host 127.0.0.1 --port 8001`) and check `GET http://127.0.0.1:8001/health` (or view the Runtime Capabilities Banner on the React **AI Extractions** page).
   - When installed, `ocr_available` returns `true` along with `tesseract_version`.
3. **Behavior When OCR Is Unavailable (`ocr_available: false`):**
   - Digital PDFs (PyMuPDF text layer), `.xlsx`/`.xls` spreadsheets (`openpyxl`), and `.csv` files (`pandas`) continue to extract normally.
   - Scanned PDFs and image uploads (`.jpg`, `.jpeg`, `.png`) are preserved safely in private storage and marked `OCR_UNAVAILABLE` with zero fabricated values, prompting manual review or Tesseract installation.

---

## Production Deployment & Operational Readiness Guide

> Passing automated tests in local development does **not** certify production readiness. Local MongoDB, local disk storage, and `local_console` email are for development/testing only.

### 1. Environment Variables & Secrets Management
- Copy `.env.example` and replace every placeholder secret before deploying:
  - `NODE_ENV=production`
  - `JWT_ACCESS_SECRET` & `JWT_REFRESH_SECRET`: independent 32+ character CSPRNG secrets (`openssl rand -hex 32`).
  - `DATA_ENCRYPTION_KEY`: 64 hex character AES-256-GCM key (`openssl rand -hex 32`). Rotate only with a planned re-encryption migration.
  - `DOCUMENT_SERVICE_SECRET`: shared high-entropy HMAC secret between Express backend and Python `document-service`.
  - `CORS_ORIGIN` & `FRONTEND_URL`: exact HTTPS origin(s) of the deployed frontend (never `*`).
  - `ALLOW_DEV_SEED=false`: keep disabled in production.
  - Optional AI: `AI_PROVIDER=openai`, `OPENAI_API_KEY` (server-side only; never prefix with `VITE_`), `OPENAI_MODEL`, `OPENAI_TIMEOUT_MS`. Offices must also explicitly opt in via **Office Settings -> Allow external AI providers**.
  - Email: configure `EMAIL_PROVIDER=smtp` with real `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`.
  - Billing: `paymentAdapterStatus` is currently `NOT_CONFIGURED_MANUAL_ADMIN`; do not advertise self-serve billing until a real payment adapter is wired and audited.

### 2. Database Security & Backups
- Use a dedicated managed MongoDB deployment (replica set with TLS enforced, authentication enabled, IP allowlist/private VPC, and encrypted storage at rest).
- Schedule automated daily snapshots (`mongodump --oplog` or cloud point-in-time recovery) and periodically test restores into an isolated staging environment.
- Protect `audit_logs` as append-only operational evidence.

### 3. Private Document Storage & Backups
- Set `PRIVATE_STORAGE_DIR` to encrypted private block/object storage outside any web-accessible static root (never inside `frontend/public` or `dist/`).
- Synchronize `PRIVATE_STORAGE_DIR` backups alongside MongoDB backups because `DocumentRecord.storageKey` and `sha256` integrity metadata reference these files.
- Never serve uploaded files directly via Nginx/CDN; all downloads must continue routing through authenticated Express download endpoints (`/api/v1/documents/:id/download`).

### 4. Logging, Monitoring & Known Limitations
- Express JSON errors suppress raw stack traces in responses; aggregate server logs centrally while keeping PII/PAN/secrets scrubbed (`auditLogService.ts` redacts sensitive keys before persisting).
- Run `document-service` on a private localhost/internal network interface only so it is unreachable from the public internet without `X-Internal-Secret`.
- **Known Limitations:** TOTP MFA UI/endpoints are not yet implemented; automated self-serve payment processing is not wired; Tesseract OCR is optional/external on Windows.

## Documentation

- [SPEC.md](file:///d:/Extera%20Work/AccuPilot-AI/SPEC.md) — Complete functional & security specification
- [PLAN.md](file:///d:/Extera%20Work/AccuPilot-AI/PLAN.md) — Phased implementation plan & dependency graph
- [PROJECT_PROGRESS.md](file:///d:/Extera%20Work/AccuPilot-AI/PROJECT_PROGRESS.md) — Live requirement checklist & test status
- [ARCHITECTURE.md](file:///d:/Extera%20Work/AccuPilot-AI/ARCHITECTURE.md) — Multi-tenant & database architecture
- [SECURITY.md](file:///d:/Extera%20Work/AccuPilot-AI/SECURITY.md) — 20 mandatory security controls & test matrix
