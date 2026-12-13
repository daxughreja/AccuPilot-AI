# AccuPilot AI — Complete Product & Engineering Specification

**Tagline:** *"One Platform. Every CA's Own Office."*

## 1. Product Vision & Scope

AccuPilot AI is a multi-tenant SaaS platform for Chartered Accountant (CA) offices to manage clients, employees, documents, tasks, compliance calendars, reminders, notifications, GST/ITR preparation workflows, and an AI-assisted Audit Engine.

### Primary Business Objective
- Accelerate traditional audit preparation (which can take weeks or months) towards completion within **2 days** wherever document quality, transaction volume, audit scope, and complexity permit.
- **Professional Judgment Disclaimer:** This 2-day target applies to AI-assisted audit preparation, **not** a guaranteed statutory audit completion time. A qualified CA must verify findings, exercise professional judgment, approve working papers, and sign off on every audit.

### Integrity & Honesty Rules
- Real backend persistence with MongoDB and Mongoose; no static/fake dashboards.
- Never silently invent missing financial data or treat unverified OCR output as verified accounting data.
- Never claim live GST portal / Income Tax portal filing or integration unless an authorized integration is implemented.
- Never report a notification as `Sent` or `Delivered` when no provider is configured or delivery is unconfirmed.
- Never mark any requirement as tested (`[T]`) unless automated or verified tests ran and passed.

---

## 2. Multi-Tenant SaaS Architecture

**Model:** `ONE PLATFORM -> MULTIPLE PRIVATE CA OFFICES`

Every registered CA receives an isolated private office workspace. Strict tenant isolation is mandatory across:
- Clients, employees, memberships, and assignments
- Financial records, bank statements, GST records, ITR records
- Documents, document versions, and document requests
- Tasks, reminders, notifications, and calendar events
- Audit workspaces, checklists, findings, working papers, reconciliation jobs/results
- Audit logs and AI processing/assistant outputs

### Tenant Resolution Invariant
- Every office-owned record stores `office_id` (indexed).
- `office_id`, `user_id`, `role`, `permissions`, and `client_assignments` are **never** trusted from client request bodies, query params, or headers.
- They are resolved exclusively server-side from verified authentication tokens/sessions and active `Membership` + `EmployeeAssignment` records.

---

## 3. User Types & Access Control

### A. Super Admin (`SUPER_ADMIN`)
Platform-level administrator.
- Manage CA office registrations (approve/activate/suspend/deactivate).
- Manage subscription plans and office subscriptions.
- View platform-level aggregated statistics, storage usage, system health, and error monitoring.
- Manage platform configuration, security events, platform audit logs, and support requests.
- **Privacy Constraint:** Super Admin does **NOT** automatically receive unrestricted access to private CA office client financial documents. Exceptional support access requires an explicit, time-limited, narrowly scoped, client/office-authorized `support_requests` grant and full audit logging.

### B. CA / Office Owner (`CA_OWNER`)
Creates and owns a single private office (or active office membership).
- Manage office profile (name, CA name, logo, address, email, phone, financial year, timezone, settings, notification preferences).
- Invite, activate, deactivate, edit employees; configure per-employee granular permissions; assign/unassign clients.
- Create, edit, archive, search, filter clients; invite clients to Client Portal.
- Full access to documents, tasks, reminders, reports, compliance calendar, GST/ITR assistants, AI Assistant, and AI Audit Engine **strictly within their own office**.
- Review, approve, reject, escalate findings; approve working papers and draft audit reports.

### C. Employee (`EMPLOYEE`)
Belongs to an office via `Membership` with individually configurable permission keys:
- `clients.view`, `clients.create`, `clients.edit`, `clients.delete`
- `documents.view`, `documents.upload`, `documents.download`, `documents.delete`
- `tasks.view`, `tasks.create`, `tasks.assign`, `tasks.update`
- `reminders.view`, `reminders.create`, `reminders.edit`, `reminders.delete`, `reminders.send`
- `reports.view`, `reports.export`
- `employees.view`
- `settings.manage`
- `audit.view`, `audit.review`

**Dual-Gate Authorization Rule (Mandatory):**
For any client-scoped action, **both** conditions must pass on the backend:
1. Required module permission is granted to the employee.
2. The target client is explicitly assigned to that employee via an active `EmployeeAssignment`.
- Removing a client assignment or deactivating an employee revokes access **immediately**.

### D. Client (`CLIENT`)
Accesses the secure Client Portal.
- Log in securely, view/update allowed profile fields, view notifications.
- View document requests and upload requested documents.
- View permitted tasks, own reminders, permitted documents/reports, and respond to CA queries.
- Strictly isolated to their own `client_id` within their `office_id`.

---

## 4. Functional Modules

1. **Authentication & Office Management:** Registration, login, logout, password hashing (Argon2id/bcrypt), password reset tokens, email verification tokens, refresh/session management with revocation, MFA-ready TOTP schema fields, office profile & settings.
2. **Employee Management:** Email/token invite flow, invite acceptance registration, activate/deactivate, profile editing, per-employee granular permission matrix UI & API, client assignment/removal, activity & workload tracking.
3. **Client Management:** Entity types (Individual, Business, Proprietorship, Partnership, LLP, Private Limited, configurable), masked sensitive identifiers (PAN, bank account numbers) with role-gated reveal & audit log, archive/restore, search, filters, portal invitations.
4. **Document Management System:** Private disk/adapter storage (never public URLs), supported formats (`PDF`, `XLSX`, `XLS`, `CSV`, `JPG`, `JPEG`, `PNG`), magic-byte + MIME + extension validation, size limits, multi-file upload, categorization, client & FY folders, versioning/history, immutable source files, authorized streaming download, archive/soft-delete with audit logs, client document requests.
5. **AI Document Processing Service (Python):** FastAPI/Python microservice using PyMuPDF (digital PDFs), Tesseract OCR + Pillow/PyMuPDF rendering (scanned PDFs/images when binary available; explicit degraded status if OCR binary unavailable), `openpyxl` + `pandas` (XLSX/XLS/CSV), document type classification, financial field extraction (invoice #, dates, GSTIN, vendor/customer, taxable value, CGST/SGST/IGST, totals) with source doc, page/cell ref, confidence score, verification status (`PENDING_VERIFICATION`, `VERIFIED`, `CORRECTED`), human correction UI, and zero fabrication of missing fields.
6. **AI Audit Engine (Core Differentiator):**
   - **Audit Workspace:** Client, FY, audit type, configurable categories/scope, start date, assigned employees, documents, audit/review/completion status.
   - **Document Checklist:** Auto-generated configurable checklist per audit type (Sales register, Purchase register, Bank statements, Cash book, GL, Trial Balance, Balance Sheet, P&L, Expenses, GST returns/records, Tax records, Fixed assets, Invoices, Previous audit reports), missing doc detection, client request trigger.
   - **Automatic Data Extraction:** Structured extraction preserving immutable originals.
   - **Bank Reconciliation:** CSV/XLSX import, normalization, exact & fuzzy matching with ledger, duplicate detection, unmatched/amount-diff/date-diff detection, evidence & confidence score, manual matching & CA approval (never auto-finalize uncertain matches).
   - **Purchase & Sales Reconciliation:** Cross-check registers, ledger, invoices, GST records for missing/duplicate invoices, amount/GST calculation mismatches, invalid GSTINs, date inconsistencies with evidence.
   - **GST Audit Assistant:** Import/compare GST data, mismatch reports, client queries (no fake portal claims).
   - **Expense & Income Verification:** Category analysis, unusual amounts, duplicates, missing supporting docs, ledger inconsistencies with factual reasoning (no unsupported fraud accusations).
   - **AI Risk Detection:** Configurable risk rules (`LOW`, `MEDIUM`, `HIGH`, `CRITICAL`) with explainable evidence and reasoning.
   - **Audit Findings Dashboard & Human Verification:** Statuses (`AI_DETECTED`, `PENDING_REVIEW`, `CONFIRMED`, `REJECTED`, `RESOLVED`, `ESCALATED`), approve/reject/comment/assign investigation/request docs, immutable reviewer & change history.
   - **Audit Working Papers & Draft Report:** Auto-drafted working papers (objective, sources, procedures, reconciliation results, exceptions, evidence refs, comments, pending issues, status), PDF/Excel export, draft report clearly separating verified facts, AI observations, unresolved issues, CA conclusions, pending approvals (never auto-signed).
   - **Audit Progress Tracking:** Docs received/missing, processing/reconciliation/review progress, pending client responses, employee workload, bottleneck detection, next-action recommendations supporting 2-day workflow.
7. **GST Assistant & ITR Assistant:** Dedicated GST mismatch/reconciliation workspace and ITR preparation assistant (collect client financial info, organize docs, missing info checklists, extract relevant data, consistency checks, draft calculation summaries strictly from supported inputs, no auto-filing).
8. **Dedicated Bank Reconciliation Module:** Standalone bank statement vs. ledger reconciliation, manual corrections, match explanations, exports.
9. **Task Management:** Priorities, due dates, statuses (`PENDING`, `IN_PROGRESS`, `UNDER_REVIEW`, `COMPLETED`, `OVERDUE`, `CANCELLED`), comments, attachments, task history, employee workload, client-wise tracking.
10. **Automatic Reminder & Notification System:** Durable MongoDB-backed job queue with worker polling, idempotency keys, timezone support, retry with backoff, pause/resume, failure logs, configurable compliance deadlines (marked verified/unverified), provider adapters (In-App, SMTP/local Email adapter, optional SMS & WhatsApp Business API adapters) with honest delivery states (`PENDING`, `SENT`, `DELIVERED`, `FAILED`, `ACKNOWLEDGED`, `NOT_CONFIGURED`) and opt-out/consent checks.
11. **Client Portal:** Dedicated client UX for dashboard, requested document checklist, uploads, tasks, reminders, permitted downloads, profile, notifications.
12. **Reports & Analytics:** Office overview, client activity, employee workload, pending docs, completed/overdue tasks, reminder history, bank/GST reconciliation, audit findings/progress, activity history, PDF & Excel exports respecting all tenant/permission/assignment rules.
13. **Compliance Calendar:** Monthly/weekly views, upcoming deadlines, client-specific due dates, verification indicator on deadlines, custom events, task/reminder creation from calendar.
14. **AI Assistant:** Scoped assistant using permitted office/client data only; finds docs, summarizes permitted records, explains reconciliation diffs & audit findings, drafts client follow-ups, suggests next steps; local rule-based/deterministic adapter by default with optional external LLM adapter; clearly labeled AI-generated; requires human confirmation for consequential actions.
15. **Super Admin & Subscription Architecture:** Plans (`FREE`, `BASIC`, `PROFESSIONAL`, `ENTERPRISE`), configurable limits (users, storage, AI jobs, clients, features), trial/status management, platform metrics, error/audit monitoring, support request workflow with explicit scoped access grants.

---

## 5. Technology Stack

- **Frontend:** React 19, Vite, TypeScript, Tailwind CSS, React Router, Lucide React, accessible UI primitives.
- **Backend:** Node.js (v24.x), Express.js, TypeScript, Mongoose (MongoDB), Zod validation, Helmet, express-rate-limit, Argon2/bcryptjs, JWT + HttpOnly refresh cookies/tokens, Vitest + Supertest.
- **Database:** MongoDB Community (v8.2 detected locally).
- **Document Service:** Python (3.14.x), FastAPI, PyMuPDF (`fitz`), `openpyxl`, `pandas`, `Pillow`, `pytesseract` (graceful handling when Tesseract binary is absent).
- **Testing:** Vitest, Supertest, Playwright (E2E), pytest (Python document service).
