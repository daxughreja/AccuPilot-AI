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
