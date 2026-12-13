import { spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.NODE_ENV = 'test';
  process.env.PRIVATE_STORAGE_DIR = './storage/test-private-phase5';
  process.env.DOCUMENT_SERVICE_URL = 'http://127.0.0.1:8011';
  process.env.DOCUMENT_SERVICE_SECRET = 'test-internal-doc-secret';
});

import { createApp } from '../app.js';
import { AuditLog } from '../models/AuditLog.js';
import { DocumentRecord } from '../models/DocumentRecord.js';
import { readPrivateFile } from '../utils/storage.js';
import { clearTestDatabase, startTestMongo, stopTestMongo } from './mongoTestHelper.js';

const app = createApp();
let pythonProc: ChildProcess | null = null;

function waitForPort(port: number, host = '127.0.0.1', timeoutMs = 15000): Promise<void> {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const attempt = () => {
      const sock = net.createConnection({ port, host });
      sock.once('connect', () => {
        sock.end();
        resolve();
      });
      sock.once('error', () => {
        sock.destroy();
        if (Date.now() - started > timeoutMs) {
          reject(new Error(`Timed out waiting for document-service on ${host}:${port}`));
        } else {
          setTimeout(attempt, 200);
        }
      });
    };
    attempt();
  });
}

function buildInvoicePdfUsingPython(): Promise<Buffer> {
  const pyExe = path.resolve(process.cwd(), '../document-service/.venv/Scripts/python.exe');
  const script = `
import fitz, sys
doc = fitz.open()
page = doc.new_page()
page.insert_text((50, 72), (
    "TAX INVOICE\\n"
    "Supplier: Patel Industrial Supplies\\n"
    "GSTIN: 24AAACP1234F1Z2\\n"
    "Invoice No: INV-2025-777\\n"
    "Invoice Date: 20/05/2025\\n"
    "Taxable Value: INR 20000.00\\n"
    "CGST @ 9%: 1800.00\\n"
    "SGST @ 9%: 1800.00\\n"
    "Total Amount: INR 23600.00\\n"
))
sys.stdout.buffer.write(doc.tobytes())
doc.close()
`;
  return new Promise((resolve, reject) => {
    const p = spawn(pyExe, ['-c', script]);
    const chunks: Buffer[] = [];
    p.stdout.on('data', (d) => chunks.push(Buffer.from(d)));
    p.on('error', reject);
    p.on('close', (code) => {
      if (code === 0) resolve(Buffer.concat(chunks));
      else reject(new Error(`Failed to generate test PDF (exit ${code})`));
    });
  });
}

function buildValidPngUsingPython(): Promise<Buffer> {
  const pyExe = path.resolve(process.cwd(), '../document-service/.venv/Scripts/python.exe');
  const script = `
import io, sys
from PIL import Image
buf = io.BytesIO()
Image.new("RGB", (200, 80), "white").save(buf, format="PNG")
sys.stdout.buffer.write(buf.getvalue())
`;
  return new Promise((resolve, reject) => {
    const p = spawn(pyExe, ['-c', script]);
    const chunks: Buffer[] = [];
    p.stdout.on('data', (d) => chunks.push(Buffer.from(d)));
    p.on('error', reject);
    p.on('close', (code) => {
      if (code === 0) resolve(Buffer.concat(chunks));
      else reject(new Error(`Failed to generate test PNG (exit ${code})`));
    });
  });
}

describe('Phase 5 AI Document Processing (Node + Live Python FastAPI + MongoDB)', () => {
  beforeAll(async () => {
    await startTestMongo('accupilot_phase5_extraction');
    const pyExe = path.resolve(process.cwd(), '../document-service/.venv/Scripts/python.exe');
    const docServiceDir = path.resolve(process.cwd(), '../document-service');
    pythonProc = spawn(
      pyExe,
      ['-m', 'uvicorn', 'app.main:app', '--host', '127.0.0.1', '--port', '8011'],
      {
        cwd: docServiceDir,
        env: {
          ...process.env,
          DOCUMENT_SERVICE_SECRET: 'test-internal-doc-secret',
        },
        stdio: 'ignore',
      },
    );
    await waitForPort(8011);
  });

  beforeEach(async () => {
    await clearTestDatabase();
  });

  afterAll(async () => {
    if (pythonProc) {
      pythonProc.kill('SIGTERM');
      pythonProc = null;
    }
    await stopTestMongo();
    await fs.rm(path.resolve(process.cwd(), './storage/test-private-phase5'), {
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

  it('extracts digital PDF invoice fields with page refs, preserves original bytes, and records human verification/corrections', async () => {
    const office = await registerOffice('Extract Firm', 'ext@ca.in');
    const client = (
      await request(app)
        .post('/api/v1/clients')
        .set('Authorization', `Bearer ${office.accessToken}`)
        .send({ clientName: 'Karan', businessName: 'Karan Mfg', entityType: 'PRIVATE_LIMITED' })
    ).body.client;

    const caps = await request(app)
      .get('/api/v1/extractions/capabilities')
      .set('Authorization', `Bearer ${office.accessToken}`);
    expect(caps.status).toBe(200);
    expect(caps.body.serviceReachable).toBe(true);
    expect(caps.body.health.engines.pymupdf).toBe(true);

    const pdfBytes = await buildInvoicePdfUsingPython();
    const origSha = crypto.createHash('sha256').update(pdfBytes).digest('hex');

    const up = await request(app)
      .post('/api/v1/documents/upload')
      .set('Authorization', `Bearer ${office.accessToken}`)
      .field('clientId', client.id)
      .field('category', 'PURCHASE_INVOICES')
      .attach('file', pdfBytes, { filename: 'patel-inv.pdf', contentType: 'application/pdf' });
    expect(up.status).toBe(201);
    const docId = up.body.document.id;

    // Run extraction via Python service
    const procRes = await request(app)
      .post(`/api/v1/extractions/documents/${docId}/process`)
      .set('Authorization', `Bearer ${office.accessToken}`);
    expect(procRes.status).toBe(201);
    const ext = procRes.body.extraction;
    expect(ext.documentType).toBe('TAX_INVOICE');
    expect(ext.engineUsed).toBe('pymupdf');
    expect(ext.processingStatus).toBe('COMPLETED');

    const byKey = new Map(ext.extractedFields.map((f: { fieldKey: string }) => [f.fieldKey, f]));
    expect((byKey.get('invoice_number') as { value: string; sourceReference: string }).value).toBe('INV-2025-777');
    expect((byKey.get('invoice_number') as { sourceReference: string }).sourceReference).toBe('Page 1');
    expect((byKey.get('gstin') as { value: string }).value).toBe('24AAACP1234F1Z2');
    expect((byKey.get('total_amount') as { value: number }).value).toBe(23600);

    // Original file bytes in private storage must remain untouched
    const docRecord = await DocumentRecord.findById(docId);
    const diskBytes = await readPrivateFile(docRecord!.storageKey);
    expect(crypto.createHash('sha256').update(diskBytes).digest('hex')).toBe(origSha);

    // Human verification & correction
    const verifyRes = await request(app)
      .patch(`/api/v1/extractions/${ext.id}/fields`)
      .set('Authorization', `Bearer ${office.accessToken}`)
      .send({ fieldKey: 'invoice_number', action: 'VERIFIED' });
    expect(verifyRes.status).toBe(200);

    const correctRes = await request(app)
      .patch(`/api/v1/extractions/${ext.id}/fields`)
      .set('Authorization', `Bearer ${office.accessToken}`)
      .send({
        fieldKey: 'taxable_value',
        action: 'CORRECTED',
        newValue: 20050,
        note: 'Adjusted rounding difference per physical voucher',
      });
    expect(correctRes.status).toBe(200);
    expect(correctRes.body.extraction.correctionHistory).toHaveLength(2);
    expect(correctRes.body.extraction.verificationSummary.verifiedCount).toBe(1);
    expect(correctRes.body.extraction.verificationSummary.correctedCount).toBe(1);

    const audit = await AuditLog.findOne({
      office_id: office.office.id,
      action: 'EXTRACTION_FIELD_REVIEWED',
      targetId: ext.id,
    });
    expect(audit).toBeTruthy();
  });

  it('reports OCR_UNAVAILABLE honestly for scanned images when Tesseract is absent and never invents values', async () => {
    const office = await registerOffice('OCR Honest Firm', 'ocr@ca.in');
    const client = (
      await request(app)
        .post('/api/v1/clients')
        .set('Authorization', `Bearer ${office.accessToken}`)
        .send({ clientName: 'Scan', businessName: 'Scan Co', entityType: 'PROPRIETORSHIP' })
    ).body.client;

    const pngBytes = await buildValidPngUsingPython();
    const up = await request(app)
      .post('/api/v1/documents/upload')
      .set('Authorization', `Bearer ${office.accessToken}`)
      .field('clientId', client.id)
      .attach('file', pngBytes, { filename: 'receipt.png', contentType: 'image/png' });
    expect(up.status).toBe(201);

    const procRes = await request(app)
      .post(`/api/v1/extractions/documents/${up.body.document.id}/process`)
      .set('Authorization', `Bearer ${office.accessToken}`);
    expect(procRes.status).toBe(201);
    if (!procRes.body.extraction.ocrAvailable) {
      expect(procRes.body.extraction.processingStatus).toBe('OCR_UNAVAILABLE');
      expect(procRes.body.extraction.extractedFields).toHaveLength(0);
    }
  });

  it('enforces cross-office isolation and employee permission/assignment checks on extractions', async () => {
    const officeA = await registerOffice('Ext Office A', 'a@ext.in');
    const officeB = await registerOffice('Ext Office B', 'b@ext.in');

    const c1 = (
      await request(app)
        .post('/api/v1/clients')
        .set('Authorization', `Bearer ${officeA.accessToken}`)
        .send({ clientName: 'C1', businessName: 'C1 Ltd', entityType: 'PRIVATE_LIMITED' })
    ).body.client;

    const upCsv = await request(app)
      .post('/api/v1/documents/upload')
      .set('Authorization', `Bearer ${officeA.accessToken}`)
      .field('clientId', c1.id)
      .attach('file', Buffer.from('date,amount\n2025-04-01,1500\n'), {
        filename: 'sales.csv',
        contentType: 'text/csv',
      });

    const procRes = await request(app)
      .post(`/api/v1/extractions/documents/${upCsv.body.document.id}/process`)
      .set('Authorization', `Bearer ${officeA.accessToken}`);
    expect(procRes.status).toBe(201);
    const extId = procRes.body.extraction.id;

    // Office B cannot access Office A extraction
    const crossGet = await request(app)
      .get(`/api/v1/extractions/${extId}`)
      .set('Authorization', `Bearer ${officeB.accessToken}`);
    expect(crossGet.status).toBe(404);

    // Unassigned employee in Office A cannot access or review extraction
    const emp = (
      await request(app)
        .post('/api/v1/employees')
        .set('Authorization', `Bearer ${officeA.accessToken}`)
        .send({
          fullName: 'Unassigned Viewer',
          email: 'unassigned@ext.in',
          password: 'Password123!',
          permissions: ['documents.view'],
        })
    ).body.employee;

    const empLogin = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: 'unassigned@ext.in', password: 'Password123!' });

    const empGet = await request(app)
      .get(`/api/v1/extractions/${extId}`)
      .set('Authorization', `Bearer ${empLogin.body.accessToken}`);
    expect(empGet.status).toBe(403);

    // Assign c1 -> employee can view, but still cannot review without audit.review/documents.upload
    await request(app)
      .put(`/api/v1/employees/${emp.id}/assignments`)
      .set('Authorization', `Bearer ${officeA.accessToken}`)
      .send({ clientIds: [c1.id] });

    const empViewOk = await request(app)
      .get(`/api/v1/extractions/${extId}`)
      .set('Authorization', `Bearer ${empLogin.body.accessToken}`);
    expect(empViewOk.status).toBe(200);

    const empReviewDenied = await request(app)
      .patch(`/api/v1/extractions/${extId}/fields`)
      .set('Authorization', `Bearer ${empLogin.body.accessToken}`)
      .send({ fieldKey: 'total_amount', action: 'VERIFIED' });
    expect(empReviewDenied.status).toBe(403);
  });
});
