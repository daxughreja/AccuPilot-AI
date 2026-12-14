import fs from 'node:fs/promises';
import path from 'node:path';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.NODE_ENV = 'test';
  process.env.PRIVATE_STORAGE_DIR = './storage/test-private-phase7';
  process.env.AI_PROVIDER = 'unconfigured';
});

import { createApp } from '../app.js';
import { DocumentRecord } from '../models/DocumentRecord.js';
import { Notification } from '../models/Notification.js';
import { processDueRemindersOnce } from '../services/reminderWorker.js';
import { clearTestDatabase, startTestMongo, stopTestMongo } from './mongoTestHelper.js';

const app = createApp();

describe('Phase 7 GST, ITR, Standalone Bank Recon, Reports/Exports, Compliance Calendar, and Scoped AI Assistant', () => {
  beforeAll(async () => {
    await startTestMongo('accupilot_phase7_modules');
  });

  beforeEach(async () => {
    await clearTestDatabase();
    process.env.AI_PROVIDER = 'unconfigured';
  });

  afterAll(async () => {
    await stopTestMongo();
    await fs.rm(path.resolve(process.cwd(), './storage/test-private-phase7'), {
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
    return res.body;
  }

  function parseBinary(res: request.Response, cb: (err: Error | null, body: Buffer) => void) {
    const chunks: Buffer[] = [];
    res.on('data', (c: Buffer) => chunks.push(Buffer.from(c)));
    res.on('end', () => cb(null, Buffer.concat(chunks)));
  }

  it('handles GST Assistant multipart import, mismatch detection, CA approval, exports, and tenant/employee isolation', async () => {
    const officeA = await registerOffice('GST Firm A', 'a@gst.in');
    const officeB = await registerOffice('GST Firm B', 'b@gst.in');

    const c1 = (
      await request(app)
        .post('/api/v1/clients')
        .set('Authorization', `Bearer ${officeA.accessToken}`)
        .send({ clientName: 'Client 1', businessName: 'Kaveri Trading', entityType: 'LLP' })
    ).body.client;

    const booksCsv = [
      'invoice no,invoice date,gstin,party,taxable value,cgst,sgst,igst,total amount',
      'INV-01,2025-04-05,27AABCM1234F1Z5,Vendor A,10000,900,900,0,11800',
      'INV-02,2025-04-06,BADGSTIN,Vendor B,5000,450,450,0,6500',
    ].join('\n');

    const gstCsv = [
      'invoice no,invoice date,gstin,party,taxable value,cgst,sgst,igst,total amount',
      'INV-01,2025-04-05,27AABCM1234F1Z5,Vendor A,10000,900,900,0,12400',
      'INV-99,2025-04-09,27AABCM1234F1Z5,Vendor C,25000,2250,2250,0,29500',
    ].join('\n');

    const importRes = await request(app)
      .post('/api/v1/gst/import')
      .set('Authorization', `Bearer ${officeA.accessToken}`)
      .field('clientId', c1.id)
      .field('financialYear', '2025-26')
      .field('period', 'Apr 2025')
      .field('title', 'April 2025 Purchase vs GSTR-2B')
      .attach('booksFile', Buffer.from(booksCsv), { filename: 'books.csv', contentType: 'text/csv' })
      .attach('gstFile', Buffer.from(gstCsv), { filename: 'gstr2b.csv', contentType: 'text/csv' });

    expect(importRes.status).toBe(201);
    const rec = importRes.body.record;
    expect(rec.portalIntegrationStatus).toBe('NOT_CONNECTED_MANUAL_IMPORT');
    expect(rec.mismatches.length).toBeGreaterThanOrEqual(4);
    expect(rec.sourceDocumentIds).toHaveLength(2);

    // Immutable source files stored in DocumentRecord
    const storedCount = await DocumentRecord.countDocuments({
      office_id: officeA.office.id,
      clientId: c1.id,
    });
    expect(storedCount).toBe(2);

    // Employee without assignment cannot read/export GST record; with assignment can review, NOT CA approve
    const emp = (
      await request(app)
        .post('/api/v1/employees')
        .set('Authorization', `Bearer ${officeA.accessToken}`)
        .send({
          fullName: 'GST Reviewer',
          email: 'gst.emp@gst.in',
          password: 'Password123!',
          permissions: ['audit.view', 'audit.review', 'reports.view', 'reports.export'],
        })
    ).body.employee;

    const empLogin = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: 'gst.emp@gst.in', password: 'Password123!' });
    const empToken = empLogin.body.accessToken;

    const unassignedGet = await request(app)
      .get(`/api/v1/gst/records/${rec._id}`)
      .set('Authorization', `Bearer ${empToken}`);
    expect(unassignedGet.status).toBe(403);

    await request(app)
      .put(`/api/v1/employees/${emp.id}/assignments`)
      .set('Authorization', `Bearer ${officeA.accessToken}`)
      .send({ clientIds: [c1.id] });

    const empReview = await request(app)
      .patch(`/api/v1/gst/records/${rec._id}/review`)
      .set('Authorization', `Bearer ${empToken}`)
      .send({ status: 'UNDER_REVIEW', reviewNote: 'Checked invoices' });
    expect(empReview.status).toBe(200);

    const empApproveDenied = await request(app)
      .post(`/api/v1/gst/records/${rec._id}/approve`)
      .set('Authorization', `Bearer ${empToken}`)
      .send({});
    expect(empApproveDenied.status).toBe(403);

    const ownerApprove = await request(app)
      .post(`/api/v1/gst/records/${rec._id}/approve`)
      .set('Authorization', `Bearer ${officeA.accessToken}`)
      .send({ reviewNote: 'Partner verified' });
    expect(ownerApprove.status).toBe(200);
    expect(ownerApprove.body.record.status).toBe('CA_APPROVED');

    // Exports work for Office A and fail for Office B
    const xlsxRes = await request(app)
      .get(`/api/v1/gst/records/${rec._id}/export?format=xlsx`)
      .set('Authorization', `Bearer ${empToken}`)
      .buffer(true)
      .parse(parseBinary);
    expect(xlsxRes.status).toBe(200);
    expect((xlsxRes.body as Buffer).subarray(0, 2).toString('ascii')).toBe('PK');

    const pdfRes = await request(app)
      .get(`/api/v1/gst/records/${rec._id}/export?format=pdf`)
      .set('Authorization', `Bearer ${empToken}`)
      .buffer(true)
      .parse(parseBinary);
    expect(pdfRes.status).toBe(200);
    expect((pdfRes.body as Buffer).subarray(0, 5).toString('ascii')).toBe('%PDF-');

    const crossOffice = await request(app)
      .get(`/api/v1/gst/records/${rec._id}`)
      .set('Authorization', `Bearer ${officeB.accessToken}`);
    expect(crossOffice.status).toBe(404);
  });

  it('supports ITR Assistant draft computation, corrections, CA verification, exports, and standalone Bank Reconciliation', async () => {
    const office = await registerOffice('Tax & Bank Firm', 'tax@firm.in');
    const client = (
      await request(app)
        .post('/api/v1/clients')
        .set('Authorization', `Bearer ${office.accessToken}`)
        .send({ clientName: 'Rohan', businessName: 'Rohan Individual', entityType: 'INDIVIDUAL' })
    ).body.client;

    // 1. ITR workspace
    const itrCreate = await request(app)
      .post('/api/v1/itr/workspaces')
      .set('Authorization', `Bearer ${office.accessToken}`)
      .send({
        clientId: client.id,
        financialYear: '2025-26',
        assessmentYear: '2026-27',
        itrFormType: 'ITR-1',
        regime: 'OLD',
      });
    expect(itrCreate.status).toBe(201);
    const itrId = itrCreate.body.workspace._id;
    expect(itrCreate.body.workspace.filingStatus).toBe('DRAFT_ONLY_NO_AUTO_FILING');
    expect(itrCreate.body.workspace.missingItems.length).toBeGreaterThanOrEqual(1);

    const itrUpdate = await request(app)
      .patch(`/api/v1/itr/workspaces/${itrId}`)
      .set('Authorization', `Bearer ${office.accessToken}`)
      .send({
        incomeItems: [
          {
            itemKey: 'sal-1',
            category: 'Salary',
            description: 'Form 16 Salary',
            amount: 1200000,
            sourceDocument: 'Form16.pdf',
            verified: true,
          },
        ],
        deductionItems: [
          {
            itemKey: '80c-1',
            category: '80C',
            description: 'PPF & ELSS',
            amount: 150000,
            sourceDocument: 'InvestmentProofs.pdf',
            verified: true,
          },
        ],
        taxesPaidItems: [
          {
            taxType: 'TDS',
            description: 'Employer TDS',
            amount: 95000,
            sourceDocument: '26AS.pdf',
            verified: true,
          },
        ],
        correctionNote: 'Entered verified Form 16 and 80C figures',
      });
    expect(itrUpdate.status).toBe(200);
    expect(itrUpdate.body.workspace.draftCalculation.taxableIncome).toBe(1050000);
    expect(itrUpdate.body.workspace.draftCalculation.isFinal).toBe(false);

    const itrPdf = await request(app)
      .get(`/api/v1/itr/workspaces/${itrId}/export?format=pdf`)
      .set('Authorization', `Bearer ${office.accessToken}`)
      .buffer(true)
      .parse(parseBinary);
    expect(itrPdf.status).toBe(200);
    expect((itrPdf.body as Buffer).subarray(0, 5).toString('ascii')).toBe('%PDF-');

    const itrVerify = await request(app)
      .post(`/api/v1/itr/workspaces/${itrId}/verify`)
      .set('Authorization', `Bearer ${office.accessToken}`);
    expect(itrVerify.status).toBe(200);
    expect(itrVerify.body.workspace.status).toBe('CA_VERIFIED');

    // 2. Standalone Bank Reconciliation via multipart CSV import
    const bankCsv = [
      'date,narration,debit,credit',
      '2025-04-01,Client Payment,0,50000',
      '2025-04-04,Office Rent,15000,0',
      '2025-04-04,Office Rent,15000,0',
    ].join('\n');
    const ledgerCsv = [
      'date,narration,debit,credit',
      '2025-04-01,Client Payment,0,50000',
      '2025-04-06,Office Rent,15000,0',
    ].join('\n');

    const reconRes = await request(app)
      .post('/api/v1/bank-reconciliation/run')
      .set('Authorization', `Bearer ${office.accessToken}`)
      .field('clientId', client.id)
      .field('financialYear', '2025-26')
      .attach('bankFile', Buffer.from(bankCsv), { filename: 'bank.csv', contentType: 'text/csv' })
      .attach('ledgerFile', Buffer.from(ledgerCsv), { filename: 'ledger.csv', contentType: 'text/csv' });

    expect(reconRes.status).toBe(201);
    expect(reconRes.body.job.summary.exactMatched).toBe(1);
    expect(reconRes.body.job.summary.suggestedMatches).toBe(1);
    expect(reconRes.body.job.summary.duplicateCandidates).toBe(1);

    const reconDetail = await request(app)
      .get(`/api/v1/bank-reconciliation/jobs/${reconRes.body.job.id}`)
      .set('Authorization', `Bearer ${office.accessToken}`);
    const suggested = reconDetail.body.results.find(
      (r: { matchStatus: string }) => r.matchStatus === 'SUGGESTED_MATCH',
    );
    expect(suggested).toBeTruthy();

    const approveItem = await request(app)
      .patch(`/api/v1/bank-reconciliation/results/${suggested.id}`)
      .set('Authorization', `Bearer ${office.accessToken}`)
      .send({ matchStatus: 'APPROVED', note: 'Verified rent clearing date' });
    expect(approveItem.status).toBe(200);

    const reconXlsx = await request(app)
      .get(`/api/v1/bank-reconciliation/jobs/${reconRes.body.job.id}/export?format=xlsx`)
      .set('Authorization', `Bearer ${office.accessToken}`)
      .buffer(true)
      .parse(parseBinary);
    expect(reconXlsx.status).toBe(200);
    expect((reconXlsx.body as Buffer).subarray(0, 2).toString('ascii')).toBe('PK');
  });

  it('enforces report & export authorization, compliance calendar reminder idempotency, and scoped AI assistant safety', async () => {
    const officeA = await registerOffice('Report Firm A', 'a@rep.in');
    const officeB = await registerOffice('Report Firm B', 'b@rep.in');

    const c1 = (
      await request(app)
        .post('/api/v1/clients')
        .set('Authorization', `Bearer ${officeA.accessToken}`)
        .send({ clientName: 'Assigned C1', businessName: 'Assigned Corp', entityType: 'LLP' })
    ).body.client;

    const c2 = (
      await request(app)
        .post('/api/v1/clients')
        .set('Authorization', `Bearer ${officeA.accessToken}`)
        .send({ clientName: 'Secret C2', businessName: 'Unassigned Secret Corp', entityType: 'LLP' })
    ).body.client;

    await request(app)
      .post(`/api/v1/clients/${c1.id}/portal-access`)
      .set('Authorization', `Bearer ${officeA.accessToken}`)
      .send({ email: 'c1@portal.in', password: 'Password123!' });

    const emp = (
      await request(app)
        .post('/api/v1/employees')
        .set('Authorization', `Bearer ${officeA.accessToken}`)
        .send({
          fullName: 'Report Staff',
          email: 'rep.staff@rep.in',
          password: 'Password123!',
          permissions: ['clients.view', 'reports.view', 'reports.export', 'reminders.create', 'reminders.view'],
        })
    ).body.employee;

    await request(app)
      .put(`/api/v1/employees/${emp.id}/assignments`)
      .set('Authorization', `Bearer ${officeA.accessToken}`)
      .send({ clientIds: [c1.id] });

    const empLogin = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: 'rep.staff@rep.in', password: 'Password123!' });
    const empToken = empLogin.body.accessToken;

    // 1. Report isolation: employee sees only c1 in client-activity report and cannot export c2
    const empRepAll = await request(app)
      .get('/api/v1/reports/client-activity')
      .set('Authorization', `Bearer ${empToken}`);
    expect(empRepAll.status).toBe(200);
    expect(empRepAll.body.rows).toHaveLength(1);
    expect(empRepAll.body.rows[0].clientId).toBe(c1.id);

    const empExportC2 = await request(app)
      .get(`/api/v1/reports/client-activity/export?format=xlsx&clientId=${c2.id}`)
      .set('Authorization', `Bearer ${empToken}`);
    expect(empExportC2.status).toBe(403);

    const empExportC1 = await request(app)
      .get(`/api/v1/reports/client-activity/export?format=pdf&clientId=${c1.id}`)
      .set('Authorization', `Bearer ${empToken}`)
      .buffer(true)
      .parse(parseBinary);
    expect(empExportC1.status).toBe(200);
    expect((empExportC1.body as Buffer).subarray(0, 5).toString('ascii')).toBe('%PDF-');

    // Office B sees 0 of Office A's clients in report
    const officeBRep = await request(app)
      .get('/api/v1/reports/client-activity')
      .set('Authorization', `Bearer ${officeB.accessToken}`);
    expect(officeBRep.body.rows).toHaveLength(0);

    // 2. Compliance Calendar & linked Phase 4 durable reminder idempotency
    const dueIso = new Date(Date.now() - 30_000).toISOString();
    const evRes = await request(app)
      .post('/api/v1/calendar/events')
      .set('Authorization', `Bearer ${officeA.accessToken}`)
      .send({
        clientId: c1.id,
        title: 'GSTR-3B Due Date',
        category: 'GST',
        dueDate: dueIso,
        priority: 'HIGH',
        createReminder: true,
        reminderChannels: ['IN_APP'],
      });
    expect(evRes.status).toBe(201);
    expect(evRes.body.event.deadlineVerifiedByCa).toBe(false);
    expect(evRes.body.event.linkedReminderId).toBeTruthy();

    // Employee cannot verify statutory deadline; CA Owner can
    const empVerifyCal = await request(app)
      .post(`/api/v1/calendar/events/${evRes.body.event._id}/verify-deadline`)
      .set('Authorization', `Bearer ${empToken}`);
    expect(empVerifyCal.status).toBe(403);

    const ownerVerifyCal = await request(app)
      .post(`/api/v1/calendar/events/${evRes.body.event._id}/verify-deadline`)
      .set('Authorization', `Bearer ${officeA.accessToken}`);
    expect(ownerVerifyCal.status).toBe(200);
    expect(ownerVerifyCal.body.event.deadlineVerifiedByCa).toBe(true);

    // Run reminder worker twice -> idempotency prevents duplicate notifications
    await processDueRemindersOnce();
    await processDueRemindersOnce();
    const notifCount = await Notification.countDocuments({
      office_id: officeA.office.id,
      reminderId: evRes.body.event.linkedReminderId,
    });
    expect(notifCount).toBe(1);

    // 3. Scoped AI Assistant: unconfigured returns clear 503 config error
    const aiUnconf = await request(app)
      .post('/api/v1/ai-assistant/query')
      .set('Authorization', `Bearer ${empToken}`)
      .send({ prompt: 'Summarize pending tasks and deadlines' });
    expect(aiUnconf.status).toBe(503);
    expect(aiUnconf.body.error.code).toBe('AI_PROVIDER_NOT_CONFIGURED');

    // Enable local_deterministic mode -> employee can query c1, CANNOT query unassigned c2
    process.env.AI_PROVIDER = 'local_deterministic';

    const aiC2Denied = await request(app)
      .post('/api/v1/ai-assistant/query')
      .set('Authorization', `Bearer ${empToken}`)
      .send({ clientId: c2.id, prompt: 'Summarize documents for C2' });
    expect(aiC2Denied.status).toBe(403);

    const aiC1Ok = await request(app)
      .post('/api/v1/ai-assistant/query')
      .set('Authorization', `Bearer ${empToken}`)
      .send({ clientId: c1.id, prompt: 'Summarize tasks and upcoming deadlines' });
    expect(aiC1Ok.status).toBe(200);
    expect(aiC1Ok.body.response.aiGenerated).toBe(true);
    expect(aiC1Ok.body.response.requiresHumanApproval).toBe(true);
    expect(aiC1Ok.body.response.answer).toContain('GSTR-3B Due Date');
  });
});
