# AccuPilot AI — System Architecture

## 1. High-Level Topology

```text
+-----------------------+        HTTPS / REST        +---------------------------+
|   React + Vite SPA    | <------------------------> |   Node.js + Express API   |
|  (CA, Employee,       |    JWT + HttpOnly Cookie   |   (TypeScript, Zod,       |
|   Client, SuperAdmin) |                            |    Tenant/RBAC Guards)    |
+-----------------------+                            +-------------+-------------+
                                                                   |
                          +----------------------------------------+----------------------------------------+
                          |                                        |                                        |
                          v                                        v                                        v
             +-------------------------+             +---------------------------+            +------------------------+
             |   MongoDB (Mongoose)    |             |  Private File Storage     |            |  Python Document       |
             |  - 24 Collections       |             |  (Local private disk /    |            |  Service (FastAPI)     |
             |  - office_id Indexed    |             |   Adapter, never public)  |            |  - PyMuPDF / OCR       |
             |  - Durable Job Queue    |             |  - Immutable Originals    |            |  - openpyxl / pandas   |
             +-------------------------+             +---------------------------+            +------------------------+
```

## 2. Multi-Tenant Isolation Model

- **Logical Database Isolation via Mandatory `office_id`:** Every office-scoped collection embeds `office_id: ObjectId` (indexed, immutable after creation).
- **Server-Side Context Injection:**
  1. `authenticate` verifies the JWT access token, checks active user status and token version (`session_version`), and populates `req.auth`.
  2. `resolveOfficeContext` reads the user's verified `Membership` record from MongoDB (never from `req.body.office_id`, `req.query.office_id`, or headers unless validating a user who belongs to multiple offices against their verified `Membership` table).
  3. `requirePermission(perm)` checks `Membership.permissions` (or grants full office permissions for `CA_OWNER` within their own office).
  4. `requireClientAccess` verifies that an `EMPLOYEE` has an active `EmployeeAssignment` row for `(office_id, user_id, client_id)` and that a `CLIENT` matches their own `client_id`.
- **Service-Layer Enforcement:** Repository/query helpers require `office_id` as an explicit non-optional parameter on all tenant-scoped queries.

## 3. Core MongoDB Collections

| Collection | Scope | Key Indexes & Notes |
|---|---|---|
| `offices` | Platform | Unique `slug`, `owner_user_id`, `status`, `subscription_id` |
| `users` | Platform | Unique lowercase `email`, `user_type`, `is_active`, `email_verified`, `mfa_enabled` |
| `memberships` | Office | Unique `(office_id, user_id)`, `permissions[]`, `status` |
| `roles` | Office/System | Built-in templates & custom office role presets |
| `permissions` | System | Canonical permission registry (`clients.view`, `audit.review`, etc.) |
| `clients` | Office | `(office_id, status)`, `(office_id, pan_hash)`, `portal_user_id` |
| `employee_assignments` | Office | Unique `(office_id, employee_user_id, client_id)` |
| `documents` | Office | `(office_id, client_id, financial_year)`, `storage_key`, `sha256`, `version` |
| `document_requests` | Office | `(office_id, client_id, status)` |
| `tasks` | Office | `(office_id, client_id, status)`, `(office_id, assigned_to, due_date)` |
| `reminders` | Office | `(office_id, next_run_at, status)`, unique idempotency keys on executions |
| `notifications` | Office | `(office_id, recipient_user_id, read_at)`, `delivery_status` |
| `audit_workspaces` | Office | `(office_id, client_id, financial_year)` |
| `audit_checklists` | Office | `(office_id, workspace_id)` |
| `audit_findings` | Office | `(office_id, workspace_id, risk_level, status)` |
| `audit_working_papers` | Office | `(office_id, workspace_id)` |
| `reconciliation_jobs` | Office | `(office_id, client_id, job_type, status)` |
| `reconciliation_results` | Office | `(office_id, job_id, match_status)` |
| `gst_records` | Office | `(office_id, client_id, period, record_type)` |
| `itr_records` | Office | `(office_id, client_id, assessment_year)` |
| `calendar_events` | Office/System | `(office_id, due_date)`, `verified_source` |
| `audit_logs` | Office/Platform | Append-only `(office_id, created_at)`, `(actor_user_id, action)` |
| `subscriptions` | Platform | `(office_id, plan, status)` |
| `support_requests` | Platform/Office | Explicit `office_id`, `granted_by_user_id`, `expires_at`, `scope` |

## 4. Durable Background Workers

- **Reminder & Notification Worker:** Polls `reminders` where `status = 'ACTIVE'` and `next_run_at <= now` using atomic `findOneAndUpdate` locking (`lock_until`) + deterministic `idempotency_key` (`reminderId:occurrenceIso`) stored in `reminder_executions` / `notifications` so restarts never double-send.
- **Document Processing Queue:** Tracks extraction jobs in MongoDB, invokes the Python `document-service` over localhost with an internal shared HMAC/API token, stores extracted structured records with page/cell references and confidence scores, and never overwrites immutable source files.

## 5. Provider Adapter Pattern (Zero-Budget Ready)

- **Document AI / Assistant:** `LocalRuleBasedAdapter` (`AI_PROVIDER=local_deterministic` for deterministic, authorized-scope summaries) + optional `ExternalLLMAdapter` (`AI_PROVIDER=openai` with server-side `OPENAI_API_KEY`, configurable `OPENAI_MODEL`, `OPENAI_TIMEOUT_MS`, rate limit, token-capped authorized context, and office-level `settings.aiExternalEnabled` gate), defaulting to `AI_PROVIDER=unconfigured` (honestly returns configuration instructions when unset).
- **Notifications:** `InAppAdapter` (always active) + `SmtpEmailAdapter` / `LocalConsoleEmailAdapter` + optional `SmsAdapter` / `WhatsAppAdapter` (honestly report `NOT_CONFIGURED` when credentials are absent).
- **Exports & Tabular Import:** Shared `exportService` (`exceljs` `.xlsx` & `pdfkit` `.pdf`) and `tabularImportService` (CSV/XLSX parsing while preserving immutable `DocumentRecord` originals).
- **Payments & Platform Controls:** `subscriptionService` (usage calculation & API quota/read-only enforcement across `users`, `clients`, `storageMb`, `aiJobsPerMonth`, `aiAuditEnabled`, grace periods) + `ManualPlanAdapter` (`NOT_CONFIGURED_MANUAL_ADMIN`, no fake payment success) + audited Break-Glass Support Access (`/api/v1/super-admin/*` + `/api/v1/support-requests/*`).
