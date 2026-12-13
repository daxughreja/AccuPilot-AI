import fs from 'node:fs/promises';
import path from 'node:path';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.NODE_ENV = 'test';
  process.env.PRIVATE_STORAGE_DIR = './storage/test-private-phase6';
});

import { createApp } from '../app.js';
import { clearTestDatabase, startTestMongo, stopTestMongo } from './mongoTestHelper.js';

const app = createApp();

describe('Phase 6 AI Audit Engine (Checklists, Bank/GST Recon, Risk Detection, Working Papers, Exports)', () => {
  beforeAll(async () => {
    await startTestMongo('accupilot_phase6_audit_engine');
  });

  beforeEach(async () => {
    await clearTestDatabase();
  });

  afterAll(async () => {
    await stopTestMongo();
    await fs.rm(path.resolve(process.cwd(), './storage/test-private-phase6'), {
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

  it('runs complete audit workflow: checklist, bank recon, GST mismatch, expense anomaly, working paper PDF/XLSX export, draft report, and CA sign-off', async () => {
    const office = await registerOffice('Audit Pro CA', 'ca@auditpro.in');
    const client = (
      await request(app)
        .post('/api/v1/clients')
        .set('Authorization', `Bearer ${office.accessToken}`)
        .send({
          clientName: 'Neha',
          businessName: 'Neha Manufacturing Pvt Ltd',
          entityType: 'PRIVATE_LIMITED',
          financialYear: '2025-26',
        })
    ).body.client;

    // Upload one document (BANK_STATEMENTS) before creating workspace
    await request(app)
      .post('/api/v1/documents/upload')
      .set('Authorization', `Bearer ${office.accessToken}`)
      .field('clientId', client.id)
      .field('financialYear', '2025-26')
      .field('category', 'BANK_STATEMENTS')
      .attach('file', Buffer.from('date,amount\n2025-04-01,10000\n'), {
        filename: 'hdfc-fy26.csv',
        contentType: 'text/csv',
      });

    // 1. Create audit workspace
    const wsRes = await request(app)
      .post('/api/v1/audit/workspaces')
      .set('Authorization', `Bearer ${office.accessToken}`)
      .send({
        clientId: client.id,
        financialYear: '2025-26',
        title: 'Statutory Audit FY 2025-26',
        auditType: 'STATUTORY_AUDIT',
        auditScope: 'Full books, bank reconciliation, GST and expense verification',
      });
    expect(wsRes.status).toBe(201);
    const wsId = wsRes.body.workspace.id;
    const bankChecklistItem = wsRes.body.checklist.items.find(
      (i: { itemKey: string }) => i.itemKey === 'BANK_STATEMENTS',
    );
    expect(bankChecklistItem.status).toBe('RECEIVED');

    // Trigger client document request for missing SALES_REGISTER
    const reqChecklist = await request(app)
      .patch(`/api/v1/audit/workspaces/${wsId}/checklist`)
      .set('Authorization', `Bearer ${office.accessToken}`)
      .send({ itemKey: 'SALES_REGISTER', requestFromClient: true });
    expect(reqChecklist.status).toBe(200);
    const salesItem = reqChecklist.body.checklist.items.find(
      (i: { itemKey: string }) => i.itemKey === 'SALES_REGISTER',
    );
    expect(salesItem.status).toBe('REQUESTED');

    // 2. Bank reconciliation (1 exact match, 1 suggested match with date diff, 1 duplicate, 1 unmatched bank)
    const bankRecon = await request(app)
      .post(`/api/v1/audit/workspaces/${wsId}/bank-reconciliation`)
      .set('Authorization', `Bearer ${office.accessToken}`)
      .send({
        bankEntries: [
          { date: '2025-04-01', amount: 10000, narration: 'NEFT Client A', sourceDocument: 'hdfc.csv', sourceReference: 'Row 2' },
          { date: '2025-04-01', amount: 10000, narration: 'NEFT Client A', sourceDocument: 'hdfc.csv', sourceReference: 'Row 3' },
          { date: '2025-04-12', amount: -5000, narration: 'Vendor Payment', sourceDocument: 'hdfc.csv', sourceReference: 'Row 4' },
          { date: '2025-04-20', amount: -32000, narration: 'Unknown Transfer', sourceDocument: 'hdfc.csv', sourceReference: 'Row 5' },
        ],
        ledgerEntries: [
          { date: '2025-04-01', amount: 10000, narration: 'Client A Receipt', sourceDocument: 'ledger.csv', sourceReference: 'Row 2' },
          { date: '2025-04-10', amount: -5000, narration: 'Vendor Payment', sourceDocument: 'ledger.csv', sourceReference: 'Row 3' },
        ],
      });
    expect(bankRecon.status).toBe(201);
    expect(bankRecon.body.job.summary.exactMatched).toBe(1);
    expect(bankRecon.body.job.summary.suggestedMatches).toBe(1);
    expect(bankRecon.body.job.summary.duplicateCandidates).toBe(1);
    expect(bankRecon.body.job.summary.unmatchedLeft).toBe(2);

    // Suggested match stays unapproved until human reviews
    const reconDetail = await request(app)
      .get(`/api/v1/audit/reconciliations/${bankRecon.body.job.id}`)
      .set('Authorization', `Bearer ${office.accessToken}`);
    expect(reconDetail.status).toBe(200);
    const suggested = reconDetail.body.results.find(
      (r: { matchStatus: string }) => r.matchStatus === 'SUGGESTED_MATCH',
    );
    expect(suggested).toBeTruthy();

    const approveMatch = await request(app)
      .patch(`/api/v1/audit/reconciliation-results/${suggested.id}/approve`)
      .set('Authorization', `Bearer ${office.accessToken}`)
      .send({ matchStatus: 'APPROVED', note: 'Cheque clearing 2-day lag verified' });
    expect(approveMatch.status).toBe(200);
    expect(approveMatch.body.result.matchStatus).toBe('APPROVED');

    // 3. Purchase/Sales & GST mismatch detection
    const gstRecon = await request(app)
      .post(`/api/v1/audit/workspaces/${wsId}/gst-reconciliation`)
      .set('Authorization', `Bearer ${office.accessToken}`)
      .send({
        booksInvoices: [
          {
            invoiceNumber: 'INV-101',
            invoiceDate: '2025-04-05',
            gstin: '27AABCM1234F1Z5',
            partyName: 'Supplier X',
            taxableValue: 10000,
            cgst: 900,
            sgst: 900,
            totalAmount: 11800,
          },
          {
            invoiceNumber: 'INV-102',
            invoiceDate: '2025-04-08',
            gstin: 'INVALID-GSTIN',
            partyName: 'Supplier Y',
            taxableValue: 5000,
            cgst: 450,
            sgst: 450,
            totalAmount: 7500, // arithmetic mismatch + missing in GST + invalid GSTIN
          },
        ],
        gstInvoices: [
          {
            invoiceNumber: 'INV-101',
            invoiceDate: '2025-04-05',
            gstin: '27AABCM1234F1Z5',
            partyName: 'Supplier X',
            taxableValue: 10000,
            cgst: 900,
            sgst: 900,
            totalAmount: 12500, // mismatch vs books
          },
        ],
      });
    expect(gstRecon.status).toBe(201);
    expect(gstRecon.body.findingsCount).toBeGreaterThanOrEqual(3);

    // 4. Expense & income verification
    const expRes = await request(app)
      .post(`/api/v1/audit/workspaces/${wsId}/expense-income-check`)
      .set('Authorization', `Bearer ${office.accessToken}`)
      .send({
        entries: [
          { date: '2025-04-02', category: 'Office Supplies', partyName: 'Stationers', amount: 1200, voucherRef: 'V-1', entryType: 'EXPENSE' },
          { date: '2025-04-03', category: 'Office Supplies', partyName: 'Stationers', amount: 1400, voucherRef: 'V-2', entryType: 'EXPENSE' },
          { date: '2025-04-04', category: 'Travel', partyName: 'Cab Co', amount: 1500, voucherRef: 'V-3', entryType: 'EXPENSE' },
          { date: '2025-04-05', category: 'Consultancy', partyName: 'Mystery Vendor', amount: 95000, entryType: 'EXPENSE' },
        ],
      });
    expect(expRes.status).toBe(201);
    expect(expRes.body.findingsCount).toBeGreaterThanOrEqual(1);

    // 5. Inspect findings, review one finding + create investigation task
    const findingsRes = await request(app)
      .get(`/api/v1/audit/findings?workspaceId=${wsId}`)
      .set('Authorization', `Bearer ${office.accessToken}`);
    expect(findingsRes.status).toBe(200);
    expect(findingsRes.body.findings.length).toBeGreaterThanOrEqual(5);

    const firstFinding = findingsRes.body.findings[0];
    const reviewRes = await request(app)
      .patch(`/api/v1/audit/findings/${firstFinding.id}/review`)
      .set('Authorization', `Bearer ${office.accessToken}`)
      .send({
        status: 'CONFIRMED',
        comment: 'Verified mismatch against bank passbook',
        createInvestigationTask: true,
      });
    expect(reviewRes.status).toBe(200);
    expect(reviewRes.body.finding.status).toBe('CONFIRMED');
    expect(reviewRes.body.finding.linkedTaskId).toBeTruthy();

    // 6. Generate working paper & export real Excel + PDF
    const wpRes = await request(app)
      .post(`/api/v1/audit/workspaces/${wsId}/working-papers`)
      .set('Authorization', `Bearer ${office.accessToken}`);
    expect(wpRes.status).toBe(201);
    const wpId = wpRes.body.workingPaper.id;

    const xlsxExport = await request(app)
      .get(`/api/v1/audit/working-papers/${wpId}/export?format=xlsx`)
      .set('Authorization', `Bearer ${office.accessToken}`)
      .buffer(true)
      .parse((res, cb) => {
        const chunks: Buffer[] = [];
        res.on('data', (c) => chunks.push(Buffer.from(c)));
        res.on('end', () => cb(null, Buffer.concat(chunks)));
      });
    expect(xlsxExport.status).toBe(200);
    expect((xlsxExport.body as Buffer).subarray(0, 2).toString('ascii')).toBe('PK');

    const pdfExport = await request(app)
      .get(`/api/v1/audit/working-papers/${wpId}/export?format=pdf`)
      .set('Authorization', `Bearer ${office.accessToken}`)
      .buffer(true)
      .parse((res, cb) => {
        const chunks: Buffer[] = [];
        res.on('data', (c) => chunks.push(Buffer.from(c)));
        res.on('end', () => cb(null, Buffer.concat(chunks)));
      });
    expect(pdfExport.status).toBe(200);
    expect((pdfExport.body as Buffer).subarray(0, 5).toString('ascii')).toBe('%PDF-');

    // 7. Draft report separates verified facts vs AI observations & is never auto-signed
    const reportRes = await request(app)
      .get(`/api/v1/audit/workspaces/${wsId}/draft-report`)
      .set('Authorization', `Bearer ${office.accessToken}`);
    expect(reportRes.status).toBe(200);
    expect(reportRes.body.report.disclaimer).toContain('DRAFT REPORT');
    expect(reportRes.body.report.verifiedFacts.length).toBeGreaterThanOrEqual(1);
    expect(reportRes.body.report.pendingApprovals.caSignOffCompleted).toBe(false);

    // 8. Progress tracker reports bottlenecks & nextAction
    const progRes = await request(app)
      .get(`/api/v1/audit/workspaces/${wsId}/progress`)
      .set('Authorization', `Bearer ${office.accessToken}`);
    expect(progRes.status).toBe(200);
    expect(progRes.body.progress.targetDays).toBe(2);
    expect(progRes.body.progress.nextAction).toBeTruthy();

    // 9. CA Owner sign-off
    const signOff = await request(app)
      .post(`/api/v1/audit/workspaces/${wsId}/ca-signoff`)
      .set('Authorization', `Bearer ${office.accessToken}`)
      .send({ caSignOffNote: 'All material discrepancies reviewed; ready for partner issue.' });
    expect(signOff.status).toBe(200);
    expect(signOff.body.workspace.completionStatus).toBe('SIGNED_OFF_BY_CA');
  });

  it('enforces cross-office isolation, employee assigned-client checks, and owner-only CA sign-off', async () => {
    const officeA = await registerOffice('Audit Isolation A', 'a@auditiso.in');
    const officeB = await registerOffice('Audit Isolation B', 'b@auditiso.in');

    const c1 = (
      await request(app)
        .post('/api/v1/clients')
        .set('Authorization', `Bearer ${officeA.accessToken}`)
        .send({ clientName: 'C1', businessName: 'C1 Corp', entityType: 'LLP' })
    ).body.client;

    const ws = (
      await request(app)
        .post('/api/v1/audit/workspaces')
        .set('Authorization', `Bearer ${officeA.accessToken}`)
        .send({
          clientId: c1.id,
          title: 'Office A Private Audit',
          auditScope: 'Full GST audit',
        })
    ).body.workspace;

    // Office B cannot access Office A workspace or findings
    const crossGet = await request(app)
      .get(`/api/v1/audit/workspaces/${ws.id}`)
      .set('Authorization', `Bearer ${officeB.accessToken}`);
    expect(crossGet.status).toBe(404);

    // Employee with audit.view & audit.review NOT assigned to c1 is blocked (403)
    const emp = (
      await request(app)
        .post('/api/v1/employees')
        .set('Authorization', `Bearer ${officeA.accessToken}`)
        .send({
          fullName: 'Audit Staff',
          email: 'staff@auditiso.in',
          password: 'Password123!',
          permissions: ['audit.view', 'audit.review'],
        })
    ).body.employee;

    const empLogin = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: 'staff@auditiso.in', password: 'Password123!' });
    const empToken = empLogin.body.accessToken;

    const empDenied = await request(app)
      .get(`/api/v1/audit/workspaces/${ws.id}`)
      .set('Authorization', `Bearer ${empToken}`);
    expect(empDenied.status).toBe(403);

    // Assign c1 -> employee can view workspace, but CANNOT perform CA Owner sign-off (403)
    await request(app)
      .put(`/api/v1/employees/${emp.id}/assignments`)
      .set('Authorization', `Bearer ${officeA.accessToken}`)
      .send({ clientIds: [c1.id] });

    const empAllowed = await request(app)
      .get(`/api/v1/audit/workspaces/${ws.id}`)
      .set('Authorization', `Bearer ${empToken}`);
    expect(empAllowed.status).toBe(200);

    const empSignOffDenied = await request(app)
      .post(`/api/v1/audit/workspaces/${ws.id}/ca-signoff`)
      .set('Authorization', `Bearer ${empToken}`)
      .send({ caSignOffNote: 'Attempted unauthorized signoff' });
    expect(empSignOffDenied.status).toBe(403);
  });
});
