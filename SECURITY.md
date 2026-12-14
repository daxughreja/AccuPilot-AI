# AccuPilot AI — Security Architecture & Controls

Security is implemented before business modules. Every control below is enforced server-side and tested automatically.

## 1. Twenty Mandatory Security Controls

1. **Strict Multi-Tenant Isolation:** All office-owned queries enforce `office_id` derived from the verified session/membership, never from request parameters.
2. **Server-Side Authorization:** Every route executes `authenticate`, `requireActiveAccount`, `resolveOfficeContext`, and route-specific RBAC/ABAC middleware.
3. **Deny-By-Default Permissions:** Employees start with zero permissions; only explicitly assigned permissions in `Membership.permissions` are allowed.
4. **Secure Authentication:** Short-lived JWT access tokens (`15m`), DB-backed refresh tokens with rotation & revocation, `session_version` invalidation on password change/deactivation/logout.
5. **Password Hashing:** `bcryptjs` (cost >= 12) or `argon2` hashing; reset & verification tokens stored as SHA-256 hashes with expiry and single-use invalidation.
6. **Input Validation:** Strict Zod schema validation on `body`, `query`, and `params` rejecting unexpected/unknown fields (preventing mass assignment).
7. **Rate Limiting:** Tiered `express-rate-limit` policies (strict limits on `/auth/login`, `/auth/register`, `/auth/forgot-password`; standard limits on API routes).
8. **Secure HTTP Headers:** `helmet` configured with CSP, X-Content-Type-Options, X-Frame-Options, Referrer-Policy, HSTS (in production).
9. **CORS Configuration:** Explicit allowlist from `CORS_ORIGIN`; wildcard `*` with credentials is forbidden.
10. **NoSQL Injection Protection:** Custom recursive sanitizer stripping `$`-prefixed keys and `.` injection patterns from `req.body`, `req.query`, and `req.params`, combined with Zod type enforcement.
11. **IDOR Protection:** Resource lookups filter by `{ _id: resourceId, office_id: req.auth.officeId }` and verify client assignments before returning data or `404`/`403`.
12. **Privilege Escalation Prevention:** Employees cannot modify their own `permissions`, `role`, `user_type`, or `office_id`; role/permission routes require `CA_OWNER` (or `settings.manage` restricted below owner privileges).
13. **Mass Assignment Prevention:** Controllers pick only explicit Zod-validated fields; MongoDB models reject or ignore client-supplied `office_id`, `created_by`, `role`, or `status` overrides.
14. **Secure File Upload Validation:** Extension allowlist (`pdf, xlsx, xls, csv, jpg, jpeg, png`), MIME check, magic-byte signature verification, max size limit (`MAX_FILE_SIZE_MB`), randomized UUID storage keys.
15. **Private Document Storage:** Files are stored outside static web roots in `PRIVATE_STORAGE_DIR` (never served via Express `static`).
16. **Secure Download Authorization:** Downloads stream through `/api/v1/documents/:id/download` only after verifying `office_id`, `documents.download` (or client ownership), and active `EmployeeAssignment`.
17. **Sensitive Field Protection:** PAN, Aadhaar (if stored), and bank account numbers are encrypted at rest (AES-256-GCM using `DATA_ENCRYPTION_KEY`) and masked in standard list/view responses (`XXXXX1234X`). Explicit reveal actions are logged.
18. **Immutable Audit Logging:** All authentication events, permission changes, assignment changes, sensitive field reveals, document uploads/downloads/deletions, audit approvals, and support access grants are written to `audit_logs`.
19. **Safe Error Responses:** Production/test error handler never leaks stack traces, database internals, or internal paths.
20. **Secret Management:** `.env` ignored by Git; `.env.example` contains placeholders only; startup validates required secrets in non-test environments.

## 2. Super Admin Isolation & Break-Glass Support Access

- `SUPER_ADMIN` tokens do **not** have an office membership and cannot query `/api/v1/clients`, `/api/v1/documents`, or `/api/v1/audit/*` directly.
- If an office owner requests technical support requiring temporary inspection, the `CA_OWNER` creates an explicit `SupportAccessGrant` (`support_requests`) specifying:
  - Target `office_id`
  - Allowed scope (e.g., `METADATA_ONLY` or specific `workspace_id`)
  - Expiration timestamp (max 24 hours)
- Every Super Admin action under an active grant is recorded in both the office's `audit_logs` and platform audit logs and can be revoked immediately by the `CA_OWNER`.

## 3. Automated Security Test Matrix (Required)

- Office A cannot list, read, update, or delete Office B's clients.
- Office A cannot download Office B's documents.
- Employee A cannot view clients, documents, tasks, or audits for unassigned Client B.
- Removing an employee's client assignment immediately revokes access on the very next request.
- Deactivating an employee immediately invalidates access across existing tokens.
- Client A cannot access Client B's portal records or documents.
- Employees cannot self-escalate permissions or assign themselves clients.
- Super Admin cannot read private client financial documents without an active, explicit office-approved grant.

## 4. Phase 1 Independent Verification & Known Limitations

### Verified Results (Phase 1)
- **Database Verification:** `phase1.security.test.ts` connects to a live local MongoDB `8.x` server (`C:\Program Files\MongoDB\Server\8.2\bin\mongod.exe` on an isolated test port), with zero database mocking.
- **Hardening Fixes Applied During Verification:**
  - Refresh token reuse detection now revokes the user's active session family, increments `sessionVersion`, and logs `REFRESH_TOKEN_REUSE_DETECTED`.
  - `/api/v1/auth/refresh` is rate-limited (`authLimiter`).
  - Password reset tokens are not issued for deactivated accounts.
  - Document uploads enforce `MAX_FILE_SIZE_MB`, sanitize filenames (`path.basename`), validate MIME-to-extension alignment, and verify magic-byte file signatures (`%PDF-`, PNG, JPEG, XLSX/PK, XLS/OLE2, non-null CSV).
  - Input sanitization strips `__proto__`, `constructor`, and `prototype` keys alongside `$`-prefixed and dotted keys.
  - Global JSON body limit is `2mb`, with `35mb` scoped exclusively to `/api/v1/documents`.
- **Automated Test Execution:** `6/6` tests passing in `backend/src/tests/phase1.security.test.ts`.

### Remaining Limitations (Honest Disclosure)
1. **MFA Enrollment/Verification:** User schema includes `mfaEnabled` and `mfaSecretEncrypted`, but TOTP enrollment/challenge endpoints are not yet implemented.
2. **Email Delivery:** Verification and password reset tokens are returned in API responses only when `NODE_ENV !== 'production'`; SMTP delivery adapter is scheduled for Phase 4.
3. **CSRF for Cookie Auth:** Access tokens use `Authorization: Bearer` headers; if browser sessions rely solely on `refreshToken` cookies, explicit `Origin`/CSRF checks should accompany cookie-based refresh in production.
4. **Super Admin Break-Glass Execution:** `SupportRequest` schema and Super Admin denial on office routes are enforced and tested, while the Super Admin dashboard and scoped grant consumption endpoints are scheduled for Phase 8.
5. **Streaming Multipart Uploads (Phase 3 Implemented):** Upgraded document uploads to true streaming `multipart/form-data` via `multer` 2.x into `_staging`, verifying size limits, MIME alignment, magic-byte signatures, and content structure before promoting to private storage (and immediately cleaning up staged files on validation or authorization failure). Verified by `17/17` backend tests across Phases 1–5 on real MongoDB `8.2` and `5/5` Python `pytest` checks.
6. **Internal Document-Service Isolation (Phase 5 Implemented):** Python FastAPI `document-service` enforces `X-Internal-Secret` via constant-time `hmac.compare_digest`, handles encrypted/malformed PDFs and missing Tesseract OCR safely without fabricating data, and Node enforces `office_id`, module permissions, and assigned-client access before extraction or field review.
7. **Audit Engine & Export Authorization (Phase 6 Implemented):** All audit workspaces, checklists, bank/GST reconciliations, findings, working paper `.xlsx`/`.pdf` exports, and draft reports enforce `office_id`, `audit.view`/`audit.review`/`reports.export`, and `EmployeeAssignment`; final CA sign-off requires `CA_OWNER` (`requireOwner`) and is never auto-signed. Verified by `19/19` backend tests on real MongoDB `8.2` and `5/5` Python `pytest` checks.
8. **Phase 7 Controls (GST, ITR, Bank Recon, Reports, Calendar, Scoped AI):**
   - Centralized reports and `.xlsx`/`.pdf` exports share identical server-side `office_id` and `EmployeeAssignment` client filters; employees requesting unassigned client reports or exports receive `403`.
   - GST and ITR assistants mark outputs as manual-import / draft-only, restrict final CA verification/approval to `CA_OWNER`, and never fabricate portal filings.
   - Compliance calendar deadline verification and recurrence are restricted to `CA_OWNER`, and linked reminders inherit Phase 4 atomic idempotency.
   - Scoped AI Assistant checks `office_id` and `verifyClientAccessForId` / `EmployeeAssignment` *before* retrieving context, keeps keys server-side, returns `503 AI_PROVIDER_NOT_CONFIGURED` when `AI_PROVIDER=unconfigured`, labels outputs AI-generated, and requires human approval for consequential actions. Verified by `22/22` backend tests across Phases 1–7 on real MongoDB `8.2` and `5/5` Python `pytest` checks.
9. **Phase 8 Final Security Review, Fixes & Verification:**
   - **Fixed Mongoose Global `sanitizeFilter` Compatibility Bug:** Removed global `mongoose.set('sanitizeFilter', true)` in `backend/src/config/db.ts` because Mongoose 8 rewrote internal server-side `$ne` and `$exists` operators into CastError failures on `server.ts` runtime; NoSQL injection protection remains strictly enforced at the Express HTTP boundary via `sanitizeInputs` (stripping `$`-prefixed keys, dotted paths, `__proto__`, `constructor`, `prototype`) combined with Zod `.strict()` schema validation on every endpoint.
   - **AuditLog Sensitive Field Redaction:** Added recursive redaction in `backend/src/services/auditLogService.ts` so `password`, `token`, `secret`, `apiKey`, `panEncrypted`, `bankDetailsEncrypted`, and raw `pan` values are redacted/masked before persistence.
   - **AI Assistant Module Permission & External AI Opt-In Gates:** Updated `runScopedAiAssistantQuery` to verify per-module permissions (`documents.view`, `audit.view`, `reports.view`, `tasks.view`, `reminders.view`) before fetching context and to block outbound OpenAI API calls unless `Office.settings.aiExternalEnabled` is explicitly enabled (`403 EXTERNAL_AI_DISABLED_FOR_OFFICE`), with `aiQueryLimiter` rate limiting and `AbortSignal.timeout`.
   - **Super Admin Status Query Alignment:** Fixed `GET /api/v1/super-admin/audit-logs` status filter enum (`FAILURE` matching `AuditLog` schema) and added `idempotencyKey` on break-glass notifications.
   - **Client Portal Route Isolation:** Wrapped staff-only React routes in `OfficeStaffOnlyRoute` in `frontend/src/App.tsx` (in addition to backend `requirePermission`/`requireOwner` guards).
   - **Remaining Limitations:** MFA TOTP enrollment/challenge UI/endpoints remain unimplemented (`mfaEnabled`/`mfaSecretEncrypted` schema-ready); cookie refresh relies on `SameSite=Lax` + CORS origin restriction; Tesseract OCR binary is not installed locally (`ocr_available: false`); live outbound OpenAI HTTP completion against OpenAI servers was not executed because no live `OPENAI_API_KEY` was supplied (HTTP error/timeout/opt-in paths verified via mocked `fetch`); payment gateway remains `NOT_CONFIGURED_MANUAL_ADMIN`. Security controls are verified by automated Phase 1–8 tests and Playwright E2E checks, which do not replace an independent third-party penetration test or statutory compliance audit.
