# AccuPilot AI — Project Progress Tracker

**Status Legend:**
- `[ ]` Pending
- `[~]` In Progress
- `[x]` Implemented
- `[T]` Tested Successfully (verified by actual test execution)

## Environment & Missing Dependency Notes
- **Available locally:** Node.js `v24.13.1`, npm `11.8.0`, Python `3.14.3`, Git `2.52.0`, MongoDB Server `8.2` (`C:\Program Files\MongoDB\Server\8.2\bin\mongod.exe`).
- **Missing / Pending install:**
  - npm workspace packages (will install per phase).
  - Python document-service packages (`pymupdf`, `openpyxl`, `pandas`, `fastapi`, `uvicorn`, `pillow`, `pytesseract`) — will be installed into `document-service/.venv` in Phase 5.
  - **Tesseract OCR binary (`tesseract`)** is not installed on this machine; Phase 5 will detect its presence at runtime, run digital PDF/Excel/CSV natively, and honestly report OCR unavailability for scanned images/PDFs until Tesseract is installed.

---

## Documentation & Planning
- [x] `SPEC.md` created
- [x] `PLAN.md` created
- [x] `PROJECT_PROGRESS.md` created
- [x] `ARCHITECTURE.md` created
- [x] `SECURITY.md` created
- [x] `README.md` created

---

## Phase 1 — Foundation and Security
- [T] Monorepo initialization (`shared/`, `backend/`, `.gitignore`, `.env.example`, TypeScript configs)
- [T] MongoDB connection manager & health check
- [T] Core Mongoose models (`Office`, `User`, `Membership`, `Client`, `EmployeeAssignment`, `AuditLog`, `Subscription`, `Session`, `AuthToken`, `SupportRequest`, `DocumentRecord`)
- [T] Password hashing (bcryptjs), JWT access tokens, DB-backed refresh sessions & revocation
- [T] CA Office registration & login/logout endpoints
- [T] Email verification & password reset token flows + MFA-ready user schema
- [T] Input validation (Zod), helmet, CORS, rate limiting, NoSQL injection sanitization, safe error handler
- [T] Server-side tenant isolation middleware (`office_id` derived from verified session/membership)
- [T] Deny-by-default RBAC permission middleware (`requirePermission`)
- [T] Client-assignment authorization guard (`requireClientAccess` / `verifyClientAccessForId`)
- [T] Immutable security & activity `AuditLog` writer
- [T] Automated Phase 1 Security Tests (6/6 passing on real MongoDB 8.2: serverInfo check, refresh reuse family revocation, single-use tokens, multi-office isolation across read/edit/delete/reveal/employee-ops, employee assignment & deactivation revocation, privilege escalation prevention, client isolation, Super Admin document & header-spoof restriction, mass assignment, magic-byte file validation, & NoSQL/prototype-key sanitization)

## Phase 2 — Office, Employee and Client Management
- [T] Office profile & settings CRUD + private logo upload/fetch handling
- [T] Employee invitation, token-based onboarding (`/accept-invite`), activate/deactivate, profile edit, activity tracking
- [x] Individual per-employee permission configuration API (`[T]`) & React Permission Matrix UI (`[x]`, TypeScript + Vite build verified; browser E2E in Phase 8)
- [T] Client management CRUD (entity types, PAN/GSTIN/bank encryption & masking, search, filters, pagination, archive/restore)
- [T] Multiple employee-to-client assignments & immediate revocation
- [T] Client portal invitation & isolated login flow
- [x] Frontend React + Vite + Tailwind CSS shell (Light/Dark theme, responsive sidebar, auth pages, Office Dashboard, Employees, Clients, Office Settings; verified via `tsc -b && vite build`, browser E2E pending Phase 8)
- [T] Phase 2 integration & authorization tests (`phase2.management.test.ts`, 3/3 passing; 9/9 total backend tests passing)

## Phase 3 — Document Management & Client Portal
- [T] Private file storage adapter with staging cleanup & streaming downloads (outside frontend public directories)
- [T] Streaming `multer` 2.x multipart upload & file validation (extension, MIME, magic bytes, PDF/CSV content checks, size limits)
- [T] Multi-file upload, document categorization, client & financial-year folder structure, immutable versioning
- [T] Authorized streaming download endpoint (preserving immutable originals)
- [T] Document search, archive/restore, soft-delete with preserved deletion history & audit logs
- [T] Document requests workflow (`PENDING` -> `SUBMITTED` -> `APPROVED`/`REJECTED`)
- [x] Client Portal UI & isolated client API routes (`[T]` backend isolation tested; `[x]` React UI built via `tsc -b && vite build`, browser E2E in Phase 8)
- [T] Phase 3 upload/download/versioning/request/portal isolation tests (`phase3.documents.test.ts`, 3/3 passing; 12/12 total backend tests passing)

## Phase 4 — Tasks, Reminders and Notifications
- [T] Task management (CRUD, priority, due dates, statuses, comments, history, workload, client visibility, employee assignment boundaries)
- [T] Durable MongoDB-backed reminder scheduler & worker (atomic locking, idempotency keys, retries with backoff, pause/resume, recurrence)
- [T] Notification system & provider adapters (In-App `DELIVERED`, Email/SMS/WhatsApp honest `NOT_CONFIGURED` status when unconfigured)
- [T] Opt-out / consent preferences, notification acknowledgement & delivery logs
- [T] Phase 4 task, reminder idempotency, and cross-tenant isolation tests (`phase4.tasksReminders.test.ts`, 2/2 passing; 14/14 total backend tests passing)

## Phase 5 — AI Document Processing
- [T] Python FastAPI `document-service` setup & HMAC-protected internal service auth (`X-Internal-Secret`)
- [T] Digital PDF extraction (PyMuPDF) & runtime-detected Tesseract OCR pipeline (`ocr_available: false` reported honestly when Tesseract binary is absent; zero invented values)
- [T] Excel (`XLSX` via `openpyxl`) and `CSV` (`pandas`) parsers with structured tabular rows & exact sheet/cell references
- [T] Document classifier & financial field extractor (invoice #, dates, GSTIN, vendor/customer, taxable value, CGST/SGST/IGST, total)
- [T] Source/page/cell references, confidence scores, missing-field flagging, & zero-fabrication rule
- [x] Extraction review & manual correction UI/API (`[T]` backend verification/correction & audit history tested; `[x]` React UI built via `tsc -b && vite build`, browser E2E in Phase 8)
- [T] Phase 5 Python (`5/5` pytest) + Node/MongoDB (`3/3` in `phase5.extraction.test.ts`; `17/17` total backend tests passing) integration & security tests

## Phase 6 — AI Audit Engine (Core)
- [T] Audit Workspace CRUD & configurable audit categories (`AuditWorkspace`)
- [T] Configurable Document Checklist + missing doc detection + direct client request trigger (`AuditChecklist`)
- [T] Bank Reconciliation Engine (exact/suggested/duplicate/unmatched, evidence, confidence, manual CA approval)
- [T] Purchase & Sales Reconciliation + GST mismatch, invalid GSTIN & arithmetic checks
- [T] Expense & Income Verification + Explainable AI Risk Detection (`LOW`/`MEDIUM`/`HIGH`/`CRITICAL`)
- [T] Audit Findings Dashboard + Human Verification workflow (`AI_DETECTED` -> `CONFIRMED`/`REJECTED`/`RESOLVED`/`ESCALATED`, investigation tasks & doc requests)
- [T] Draft Audit Working Papers + Draft Audit Report (real `.xlsx` and `.pdf` exports, clear AI vs verified separation, CA Owner-only sign-off)
- [T] Audit Progress Dashboard & 2-day accelerated workflow bottleneck tracker
- [T] Phase 6 calculation & authorization tests (`phase6.auditEngine.test.ts`, 2/2 passing; 19/19 total backend tests passing; React UI built via `tsc -b && vite build`, browser E2E in Phase 8)

## Phase 7 — GST, ITR, Reports, Calendar and AI Assistant
- [T] Dedicated GST Assistant module (`GstRecord`, CSV/XLSX import preserving immutable originals, GSTIN/arithmetic/duplicate/mismatch checks, review & CA approval, `.xlsx`/`.pdf` exports; no live GSTN portal claim)
- [T] Dedicated ITR Assistant module (`ItrRecord`, doc/extraction collection, missing-item detection, manual corrections + audit history, draft summary with CA Owner verification, `.xlsx`/`.pdf` exports; no auto-filing)
- [T] Dedicated Standalone Bank Reconciliation module (`/api/v1/bank-reconciliation`, CSV/XLSX import + Phase 6 engine reuse, manual review/resolve, `.xlsx`/`.pdf` exports)
- [T] Compliance Calendar (`CalendarEvent`, monthly/list React UI, configurable deadlines with CA verification flag, Phase 4 durable reminder integration & idempotency)
- [T] Centralized Reports & Analytics (10 report types with pagination, filters, `.xlsx`/`.pdf` exports enforcing tenant/permission/assigned-client rules)
- [T] Scoped AI Assistant (`unconfigured` honest 503 disclosure + `local_deterministic` / optional `openai` adapter strictly filtered to authorized office & assigned clients, requiring human approval)
- [T] Phase 7 module, export authorization, calendar reminder, and AI safety tests (`phase7.modules.test.ts`, 3/3 passing; 22/22 total backend tests passing; React UI built via `tsc -b && vite build`, browser E2E in Phase 8)

## Phase 8 — Super Admin, Subscriptions and Final Verification
- [T] Super Admin dashboard (`/api/v1/super-admin/*` & `SuperAdminPage.tsx`: registered/active/suspended offices, total users, subscription breakdown, storage summaries, system health, platform audit logs; zero automatic access to private client financial documents)
- [T] Subscription plans (`FREE`, `BASIC`, `PROFESSIONAL`, `ENTERPRISE`), usage calculation (`subscriptionService.ts`), limit enforcement (`maxUsers`, `maxClients`, `maxStorageMb`, `maxAiJobsPerMonth`, `aiAuditEnabled`), grace period & read-only expired/cancelled states (`NOT_CONFIGURED_MANUAL_ADMIN` honest payment adapter status)
- [T] Audited Break-Glass Support Access (`SupportRequest` + `/api/v1/support-requests/*` + `SupportRequestsPage.tsx`: Super Admin requests, CA Owner explicit approval/denial/immediate revocation, `METADATA_ONLY` & `SPECIFIC_CLIENT` scoping, automatic expiry, and dual `AuditLog` trail)
- [T] Server-side OpenAI provider integration (`OPENAI_API_KEY`, `OPENAI_MODEL`, `OPENAI_TIMEOUT_MS`, `Office.settings.aiExternalEnabled` gate, per-module permission context filtering, rate limiting, timeout & error handling; mocked HTTP verified — live OpenAI API call not executed without user API key)
- [T] Playwright Browser E2E suite (`tests/e2e/accupilot.e2e.spec.ts` against real MongoDB 8.2, Python FastAPI `document-service`, Express backend, and Vite frontend — 3/3 scenarios passing across CA Owner, Employee, Client, Office B, and Super Admin)
- [T] Final security review, regression fixes (`db.ts` filter fix, `AuditLog` redaction, AI module scoping, `OfficeStaffOnlyRoute`), OCR/deployment readiness documentation, & full Phase 1–8 verification
