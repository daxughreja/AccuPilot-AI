# AccuPilot AI

**"One Platform. Every CA's Own Office."**

AccuPilot AI is a multi-tenant SaaS platform for Chartered Accountant (CA) offices to automate financial document extraction, accelerate audit preparation towards a 2-day workflow (where scope, document quality, and complexity permit), manage clients and staff with strict least-privilege isolation, and oversee GST, ITR, bank reconciliation, tasks, reminders, and compliance calendars.

> **Professional Judgment Notice:** AccuPilot AI accelerates AI-assisted audit preparation and working-paper drafting. It does **not** guarantee statutory audit completion times and never auto-signs statutory reports. A qualified CA must verify findings, exercise professional judgment, and approve final deliverables.

---

## Tech Stack

- **Frontend:** React, Vite, TypeScript, Tailwind CSS, React Router, Lucide React
- **Backend:** Node.js (v24+), Express.js, TypeScript, Mongoose, Zod
- **Database:** MongoDB (Community Server 8.2+ locally)
- **Document Processing:** Python 3.14+, FastAPI, PyMuPDF, openpyxl, pandas, Pillow, Tesseract OCR (optional for scanned OCR)
- **Testing:** Vitest, Supertest, Playwright

## Prerequisites

- Node.js >= 20 (verified on v24.13.1) & npm
- MongoDB Community Server (8.2 detected locally at `C:\Program Files\MongoDB\Server\8.2\bin\mongod.exe`)
- Python 3.11+ (3.14.3 detected locally)
- Optional: Tesseract OCR (`tesseract` in PATH) for OCR on scanned PDFs/images

## Quick Start (Current: Phase 7 Complete, Phase 8 Next)

```bash
cp .env.example .env
npm install
npm --workspace=shared run build
npm run typecheck
npm run build:frontend
npm run test:backend
document-service\.venv\Scripts\python.exe -m pytest -c document-service\pytest.ini document-service\tests
```

### Implemented Modules
- **Phase 1:** Multi-tenant isolation, JWT + refresh rotation/reuse revocation, RBAC + assigned-client authorization, encrypted sensitive fields, immutable audit logs.
- **Phase 2:** Office profile/settings & private logo, employee invites & 23-permission matrix, client search/filter/pagination/archive/restore, React + Tailwind Light/Dark UI.
- **Phase 3:** `multer` 2.x streaming multipart uploads, magic-byte/content validation, private storage, FY/category folders, immutable versioning, archive/soft-delete history, document requests, and isolated Client Portal.
- **Phase 4:** Task management (comments, workload, client visibility), MongoDB-backed durable reminder scheduler with idempotency & retries, honest notification adapters (`NOT_CONFIGURED` vs `SENT`/`DELIVERED`), and user opt-out preferences.
- **Phase 5:** Python FastAPI `document-service` (PyMuPDF, openpyxl, pandas, runtime Tesseract detection), HMAC-authenticated Node integration, confidence scores, page/cell references, and human verification/correction audit history.
- **Phase 6:** Core AI Audit Engine (workspaces, configurable checklists, Bank & GST reconciliations, explainable expense/income risk detection, human finding review, working papers with `.xlsx`/`.pdf` exports, draft reports, 2-day bottleneck tracker, and CA Owner-only sign-off).
- **Phase 7:** Dedicated GST Assistant, ITR Assistant, Standalone Bank Reconciliation, 10 Centralized Reports with `.xlsx`/`.pdf` exports, Compliance Calendar linked to durable reminders, and Scoped AI Assistant (`AI_PROVIDER=unconfigured | local_deterministic | openai`).

## Documentation

- [SPEC.md](file:///d:/Extera%20Work/AccuPilot-AI/SPEC.md) — Complete functional & security specification
- [PLAN.md](file:///d:/Extera%20Work/AccuPilot-AI/PLAN.md) — Phased implementation plan & dependency graph
- [PROJECT_PROGRESS.md](file:///d:/Extera%20Work/AccuPilot-AI/PROJECT_PROGRESS.md) — Live requirement checklist & test status
- [ARCHITECTURE.md](file:///d:/Extera%20Work/AccuPilot-AI/ARCHITECTURE.md) — Multi-tenant & database architecture
- [SECURITY.md](file:///d:/Extera%20Work/AccuPilot-AI/SECURITY.md) — 20 mandatory security controls & test matrix
