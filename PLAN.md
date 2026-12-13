# AccuPilot AI — Implementation Plan

## Monorepo Layout

```text
AccuPilot-AI/
├── frontend/               # React + Vite + TypeScript + Tailwind CSS UI
├── backend/                # Node.js + Express + TypeScript + Mongoose REST API
├── document-service/       # Python FastAPI service (PyMuPDF, openpyxl, pandas, OCR)
├── shared/                 # Shared TypeScript types, permission keys, constants, schemas
├── docs/                   # Additional technical notes & API docs
├── scripts/                # Dev seeding, startup, and verification scripts
├── tests/                  # Cross-service integration & Playwright E2E tests
├── SPEC.md
├── PLAN.md
├── PROJECT_PROGRESS.md
├── ARCHITECTURE.md
├── SECURITY.md
├── README.md
├── .env.example
└── .gitignore
```

## Module Dependency Graph

1. **Shared & Backend Foundation (Phase 1)** -> Required by all modules.
   - Models (`Office`, `User`, `Membership`, `Role`, `Permission`, `Client`, `EmployeeAssignment`, `AuditLog`, `Subscription`)
   - Auth (JWT access + DB-backed refresh sessions, password reset, email verification, MFA-ready fields)
   - Tenant Isolation, RBAC Permission, and Client-Assignment Middlewares
   - Automated Tenant & Auth Isolation Security Suite
2. **Office, Employee & Client Management (Phase 2)** -> Depends on Phase 1.
   - Office settings & dashboard stats
   - Employee invite, registration, activation, per-employee permissions UI
   - Client CRUD, entity types, masked sensitive fields, assignment management, frontend auth shell
3. **Document Management & Client Portal (Phase 3)** -> Depends on Phase 2.
   - Private file storage, magic-byte validation, versioning, authorized downloads
   - Client & FY folder organization, search
   - Document requests & Client Portal UI
4. **Tasks, Durable Reminders & Notifications (Phase 4)** -> Depends on Phase 2 & 3.
   - Task CRUD, status workflow, comments, attachments, workload
   - MongoDB-backed durable reminder scheduler & job queue with idempotency & retries
   - Provider adapters (In-App, Email/SMTP/local sink, SMS/WhatsApp stubbed honestly as `NOT_CONFIGURED` until configured)
5. **AI Document Processing Service (Phase 5)** -> Depends on Phase 3.
   - Python FastAPI microservice with shared internal HMAC/secret auth
   - Digital PDF, XLSX/XLS/CSV, OCR pipeline with confidence & cell/page refs
   - Extraction review & manual verification workflow in Backend + Frontend
6. **AI Audit Engine (Phase 6 — Core)** -> Depends on Phase 3, 4, 5.
   - Audit Workspace & configurable Checklists
   - Bank Reconciliation engine (exact + fuzzy matching, duplicates, evidence)
   - Purchase/Sales & GST Reconciliation
   - Expense/Income verification & Explainable AI Risk Detection
   - Findings dashboard, CA verification workflow, Working Papers, Draft Report, 2-day Progress Tracker
7. **GST Assistant, ITR Assistant, Reports, Calendar & AI Assistant (Phase 7)** -> Depends on Phase 4, 5, 6.
   - Dedicated GST Assistant & ITR Assistant
   - Standalone Bank Reconciliation UI/API
   - Compliance Calendar (verifiable dates + custom events)
   - Office/Client/Employee/Audit Reports with PDF & Excel exports
   - Tenant-scoped AI Assistant with provider adapter
8. **Super Admin, Subscriptions & Hardening (Phase 8)** -> Depends on Phases 1–7.
   - Super Admin dashboard, office status & subscription limit enforcement
   - Audited break-glass support request workflow
   - Full Playwright E2E multi-office & employee isolation suite, security audit, docs polish

## Verification Gate Policy

- Every phase concludes with:
  1. TypeScript type-checking (`tsc --noEmit`) & lint checks
  2. Unit + Integration + Security tests (Vitest + Supertest)
  3. Updating `PROJECT_PROGRESS.md` (`[x]` Implemented, `[T]` Tested Successfully only after real pass)
  4. Git commit of the verified phase
