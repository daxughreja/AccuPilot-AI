import fs from 'node:fs/promises';
import path from 'node:path';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.NODE_ENV = 'test';
  process.env.PRIVATE_STORAGE_DIR = './storage/test-private-phase8';
  process.env.AI_PROVIDER = 'unconfigured';
});

import { createApp } from '../app.js';
import { AuditLog, SupportRequest, User } from '../models/index.js';
import { recordAuditLog } from '../services/auditLogService.js';
import { hashPassword } from '../utils/crypto.js';
import { clearTestDatabase, startTestMongo, stopTestMongo } from './mongoTestHelper.js';

const app = createApp();

describe('Phase 8 Super Admin, Subscription Enforcement, Break-Glass Support & OpenAI Security', () => {
  beforeAll(async () => {
    await startTestMongo('accupilot_phase8_admin_support');
  });

  beforeEach(async () => {
    await clearTestDatabase();
    process.env.AI_PROVIDER = 'unconfigured';
    delete process.env.OPENAI_API_KEY;
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await stopTestMongo();
    await fs.rm(path.resolve(process.cwd(), './storage/test-private-phase8'), {
      recursive: true,
      force: true,
    });
  });

  async function registerOffice(name: string, email: string) {
    const res = await request(app).post('/api/v1/auth/register-office').send({
      officeName: name,
      caName: `${name} CA`,
      email,
      password: 'Password123!',
    });
    expect(res.status).toBe(201);
    return {
      token: res.body.accessToken as string,
      officeId: res.body.office.id as string,
      userId: res.body.user.id as string,
    };
  }

  async function createAndLoginSuperAdmin(email = 'platform.admin@accupilot.local') {
    const passwordHash = await hashPassword('SuperAdmin123!');
    await User.create({
      email,
      passwordHash,
      fullName: 'Platform Root Admin',
      userType: 'SUPER_ADMIN',
      isActive: true,
      emailVerified: true,
      sessionVersion: 1,
    });
    const loginRes = await request(app).post('/api/v1/auth/login').send({
      email,
      password: 'SuperAdmin123!',
    });
    expect(loginRes.status).toBe(200);
    return {
      token: loginRes.body.accessToken as string,
      userId: loginRes.body.user.id as string,
    };
  }

  it('1. Enforces Super Admin isolation and exposes platform metrics without client financial data', async () => {
    const officeA = await registerOffice('Alpha Partners', 'alpha@firm.in');
    const officeB = await registerOffice('Beta Associates', 'beta@firm.in');
    const admin = await createAndLoginSuperAdmin();

    // Super Admin cannot access private office routes directly
    const directClientRes = await request(app)
      .get('/api/v1/clients')
      .set('Authorization', `Bearer ${admin.token}`);
    expect(directClientRes.status).toBe(403);

    const directDocsRes = await request(app)
      .get('/api/v1/documents')
      .set('Authorization', `Bearer ${admin.token}`);
    expect(directDocsRes.status).toBe(403);

    // CA Owner cannot access Super Admin routes
    const ownerAdminRes = await request(app)
      .get('/api/v1/super-admin/dashboard')
      .set('Authorization', `Bearer ${officeA.token}`);
    expect(ownerAdminRes.status).toBe(403);

    // Super Admin dashboard returns accurate office counts and honest payment adapter status
    const dashRes = await request(app)
      .get('/api/v1/super-admin/dashboard')
      .set('Authorization', `Bearer ${admin.token}`);
    expect(dashRes.status).toBe(200);
    expect(dashRes.body.stats.totalOffices).toBe(2);
    expect(dashRes.body.stats.activeOffices).toBe(2);
    expect(dashRes.body.subscriptions.paymentAdapterStatus).toBe('NOT_CONFIGURED_MANUAL_ADMIN');

    // Suspend Office B and confirm Office B login/routes are blocked while Office A remains active
    const suspendRes = await request(app)
      .patch(`/api/v1/super-admin/offices/${officeB.officeId}/status`)
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ status: 'SUSPENDED', reason: 'Account compliance hold' });
    expect(suspendRes.status).toBe(200);
    expect(suspendRes.body.office.status).toBe('SUSPENDED');

    const officeBCheck = await request(app)
      .get('/api/v1/office/profile')
      .set('Authorization', `Bearer ${officeB.token}`);
    expect(officeBCheck.status).toBe(403);

    const officeACheck = await request(app)
      .get('/api/v1/office/profile')
      .set('Authorization', `Bearer ${officeA.token}`);
    expect(officeACheck.status).toBe(200);
  });

  it('2. Enforces subscription limits, read-only expired/cancelled states, and grace period on backend APIs', async () => {
    const officeA = await registerOffice('Quota Office', 'quota@firm.in');
    const admin = await createAndLoginSuperAdmin();

    // Tighten limits on Office A to 1 client, 1 user, aiAuditEnabled=false
    const subPatch = await request(app)
      .patch(`/api/v1/super-admin/offices/${officeA.officeId}/subscription`)
      .set('Authorization', `Bearer ${admin.token}`)
      .send({
        plan: 'FREE',
        status: 'ACTIVE',
        limits: {
          maxUsers: 1,
          maxClients: 1,
          maxStorageMb: 10,
          maxAiJobsPerMonth: 5,
          aiAuditEnabled: false,
        },
      });
    expect(subPatch.status).toBe(200);

    // 1st client succeeds
    const c1 = await request(app)
      .post('/api/v1/clients')
      .set('Authorization', `Bearer ${officeA.token}`)
      .send({
        clientName: 'First Client',
        businessName: 'First Biz Pvt Ltd',
        entityType: 'PRIVATE_LIMITED',
      });
    expect(c1.status).toBe(201);

    // 2nd client blocked by subscription client limit
    const c2 = await request(app)
      .post('/api/v1/clients')
      .set('Authorization', `Bearer ${officeA.token}`)
      .send({
        clientName: 'Second Client',
        businessName: 'Second Biz Pvt Ltd',
        entityType: 'PRIVATE_LIMITED',
      });
    expect(c2.status).toBe(403);
    expect(c2.body.error.code).toBe('SUBSCRIPTION_LIMIT_REACHED');

    // User limit already at 1 (CA_OWNER), inviting/creating employee fails
    const empFail = await request(app)
      .post('/api/v1/employees')
      .set('Authorization', `Bearer ${officeA.token}`)
      .send({
        email: 'emp1@quota.in',
        password: 'Password123!',
        fullName: 'Blocked Employee',
        permissions: ['clients.view'],
      });
    expect(empFail.status).toBe(403);
    expect(empFail.body.error.code).toBe('SUBSCRIPTION_LIMIT_REACHED');

    // AI Audit disabled on subscription blocks workspace creation
    const auditFail = await request(app)
      .post('/api/v1/audit/workspaces')
      .set('Authorization', `Bearer ${officeA.token}`)
      .send({
        clientId: c1.body.client.id,
        financialYear: '2025-26',
        title: 'Blocked Audit',
        auditType: 'STATUTORY_AUDIT',
        auditScope: 'Full Year',
      });
    expect(auditFail.status).toBe(403);
    expect(auditFail.body.error.code).toBe('SUBSCRIPTION_FEATURE_DISABLED');

    // Cancel subscription -> existing data remains readable (GET 200), writes blocked (403 SUBSCRIPTION_CANCELLED)
    await request(app)
      .patch(`/api/v1/super-admin/offices/${officeA.officeId}/subscription`)
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ status: 'CANCELLED' });

    const listWhileCancelled = await request(app)
      .get('/api/v1/clients')
      .set('Authorization', `Bearer ${officeA.token}`);
    expect(listWhileCancelled.status).toBe(200);
    expect(listWhileCancelled.body.clients).toHaveLength(1);

    const taskWriteWhileCancelled = await request(app)
      .post('/api/v1/tasks')
      .set('Authorization', `Bearer ${officeA.token}`)
      .send({
        clientId: c1.body.client.id,
        title: 'Write blocked while cancelled',
      });
    expect(taskWriteWhileCancelled.status).toBe(403);
    expect(taskWriteWhileCancelled.body.error.code).toBe('SUBSCRIPTION_CANCELLED');

    // Past due with active grace period permits writes again (until grace expires)
    const futureGrace = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    await request(app)
      .patch(`/api/v1/super-admin/offices/${officeA.officeId}/subscription`)
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ status: 'PAST_DUE', gracePeriodEndsAt: futureGrace });

    const taskDuringGrace = await request(app)
      .post('/api/v1/tasks')
      .set('Authorization', `Bearer ${officeA.token}`)
      .send({
        clientId: c1.body.client.id,
        title: 'Task allowed in grace period',
      });
    expect(taskDuringGrace.status).toBe(201);
  });

  it('3. Enforces break-glass support approval, scope restriction, revocation, and automatic expiry', async () => {
    const officeA = await registerOffice('Support Office A', 'supa@firm.in');
    const officeB = await registerOffice('Support Office B', 'supb@firm.in');
    const admin = await createAndLoginSuperAdmin();

    const clientRes = await request(app)
      .post('/api/v1/clients')
      .set('Authorization', `Bearer ${officeA.token}`)
      .send({
        clientName: 'Sensitive Client',
        businessName: 'Sensitive Corp',
        entityType: 'PRIVATE_LIMITED',
        pan: 'ABCDE1234F',
      });
    expect(clientRes.status).toBe(201);
    const clientId = clientRes.body.client.id as string;

    // Super Admin requests METADATA_ONLY support access
    const reqRes = await request(app)
      .post('/api/v1/super-admin/support-requests')
      .set('Authorization', `Bearer ${admin.token}`)
      .send({
        officeId: officeA.officeId,
        subject: 'Investigate upload metadata count',
        description: 'Support ticket #42 troubleshooting',
        reason: 'Customer requested storage check',
        requestedScope: 'METADATA_ONLY',
        requestedDurationMinutes: 30,
      });
    expect(reqRes.status).toBe(201);
    const reqId = reqRes.body.supportRequest.id as string;

    // Unapproved access is DENIED
    const unapprovedInspect = await request(app)
      .get(`/api/v1/super-admin/support-requests/${reqId}/inspect`)
      .set('Authorization', `Bearer ${admin.token}`);
    expect(unapprovedInspect.status).toBe(403);
    expect(unapprovedInspect.body.error.code).toBe('SUPPORT_ACCESS_NOT_APPROVED');

    // Cross-office Office B Owner CANNOT approve Office A's support request
    const crossApprove = await request(app)
      .post(`/api/v1/support-requests/${reqId}/approve`)
      .set('Authorization', `Bearer ${officeB.token}`)
      .send({ scope: 'METADATA_ONLY', durationMinutes: 15 });
    expect(crossApprove.status).toBe(404);

    // Office A CA Owner approves METADATA_ONLY for 30 minutes
    const approveRes = await request(app)
      .post(`/api/v1/support-requests/${reqId}/approve`)
      .set('Authorization', `Bearer ${officeA.token}`)
      .send({ scope: 'METADATA_ONLY', durationMinutes: 30 });
    expect(approveRes.status).toBe(200);

    // Super Admin inspection succeeds and returns ONLY metadata counts (never PAN or client list)
    const inspectRes = await request(app)
      .get(`/api/v1/super-admin/support-requests/${reqId}/inspect`)
      .set('Authorization', `Bearer ${admin.token}`);
    expect(inspectRes.status).toBe(200);
    expect(inspectRes.body.inspection.scope).toBe('METADATA_ONLY');
    expect(inspectRes.body.inspection.counts.clientsCount).toBe(1);
    expect(JSON.stringify(inspectRes.body)).not.toContain('ABCDE1234F');
    expect(JSON.stringify(inspectRes.body)).not.toContain('Sensitive Corp');

    // Office A Owner revokes grant immediately
    const revokeRes = await request(app)
      .post(`/api/v1/support-requests/${reqId}/revoke`)
      .set('Authorization', `Bearer ${officeA.token}`);
    expect(revokeRes.status).toBe(200);

    const afterRevoke = await request(app)
      .get(`/api/v1/super-admin/support-requests/${reqId}/inspect`)
      .set('Authorization', `Bearer ${admin.token}`);
    expect(afterRevoke.status).toBe(403);
    expect(afterRevoke.body.error.code).toBe('SUPPORT_ACCESS_REVOKED');

    // SPECIFIC_CLIENT grant expiry test
    const req2 = await request(app)
      .post('/api/v1/super-admin/support-requests')
      .set('Authorization', `Bearer ${admin.token}`)
      .send({
        officeId: officeA.officeId,
        subject: 'Client doc metadata check',
        description: 'Ticket #43',
        reason: 'Check MIME summary',
        requestedScope: 'SPECIFIC_CLIENT',
        requestedClientId: clientId,
        requestedDurationMinutes: 15,
      });
    expect(req2.status).toBe(201);
    const req2Id = req2.body.supportRequest.id as string;

    await request(app)
      .post(`/api/v1/support-requests/${req2Id}/approve`)
      .set('Authorization', `Bearer ${officeA.token}`)
      .send({ scope: 'SPECIFIC_CLIENT', targetClientId: clientId, durationMinutes: 15 });

    // Force expiry in DB and verify automatic denial
    await SupportRequest.updateOne(
      { _id: req2Id },
      { $set: { 'accessGrant.expiresAt': new Date(Date.now() - 1000) } },
    );
    const expiredRes = await request(app)
      .get(`/api/v1/super-admin/support-requests/${req2Id}/inspect`)
      .set('Authorization', `Bearer ${admin.token}`);
    expect(expiredRes.status).toBe(403);
    expect(expiredRes.body.error.code).toBe('SUPPORT_ACCESS_EXPIRED');
  });

  it('4. Guards external OpenAI calls behind office opt-in, permission/client scoping, error handling, and AuditLog redaction', async () => {
    const officeA = await registerOffice('AI Office', 'aioffice@firm.in');

    // Configure OpenAI server-side env
    process.env.AI_PROVIDER = 'openai';
    process.env.OPENAI_API_KEY = 'sk-test-never-expose-to-client';

    // Default office has aiExternalEnabled=false -> blocked before any outbound HTTP call
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const blockedRes = await request(app)
      .post('/api/v1/ai-assistant/query')
      .set('Authorization', `Bearer ${officeA.token}`)
      .send({ prompt: 'Summarize client findings' });
    expect(blockedRes.status).toBe(403);
    expect(blockedRes.body.error.code).toBe('EXTERNAL_AI_DISABLED_FOR_OFFICE');
    expect(fetchSpy).not.toHaveBeenCalled();

    // Enable external AI on Office Settings
    const enableRes = await request(app)
      .patch('/api/v1/office/profile')
      .set('Authorization', `Bearer ${officeA.token}`)
      .send({ settings: { aiExternalEnabled: true } });
    expect(enableRes.status).toBe(200);

    // Mock successful OpenAI HTTP completion
    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          model: 'gpt-4o-mini',
          choices: [{ message: { content: 'AI Suggestion: Review open checklist items.' } }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    const okAi = await request(app)
      .post('/api/v1/ai-assistant/query')
      .set('Authorization', `Bearer ${officeA.token}`)
      .send({ prompt: 'What are pending tasks?' });
    expect(okAi.status).toBe(200);
    expect(okAi.body.response.aiGenerated).toBe(true);
    expect(okAi.body.response.requiresHumanApproval).toBe(true);
    expect(okAi.body.response.provider).toBe('openai');
    expect(JSON.stringify(okAi.body)).not.toContain('sk-test-never-expose-to-client');

    // Mock upstream 500 -> returns safe 502 error without exposing secret
    fetchSpy.mockResolvedValueOnce(new Response('Upstream Error', { status: 500 }));
    const errAi = await request(app)
      .post('/api/v1/ai-assistant/query')
      .set('Authorization', `Bearer ${officeA.token}`)
      .send({ prompt: 'Summarize tasks' });
    expect(errAi.status).toBe(502);
    expect(errAi.body.error.code).toBe('AI_PROVIDER_ERROR');
    expect(JSON.stringify(errAi.body)).not.toContain('sk-test-never-expose-to-client');

    // Verify AuditLog sensitive-key redaction regression
    await recordAuditLog({
      actorRole: 'CA_OWNER',
      action: 'SECURITY_REDACTION_CHECK',
      targetType: 'Test',
      details: {
        password: 'plain-password',
        apiKey: 'sk-secret',
        pan: 'ABCDE1234F',
        safeField: 'visible',
      },
    });
    const storedLog = await AuditLog.findOne({ action: 'SECURITY_REDACTION_CHECK' }).lean();
    expect(storedLog?.details?.password).toBe('[REDACTED]');
    expect(storedLog?.details?.apiKey).toBe('[REDACTED]');
    expect(storedLog?.details?.pan).toBe('XXXXXX234F');
    expect(storedLog?.details?.safeField).toBe('visible');
  });
});
