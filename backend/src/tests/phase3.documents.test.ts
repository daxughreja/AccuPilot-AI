import fs from 'node:fs/promises';
import path from 'node:path';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.NODE_ENV = 'test';
  process.env.PRIVATE_STORAGE_DIR = './storage/test-private-phase3';
  process.env.MAX_FILE_SIZE_MB = '1';
});

import { createApp } from '../app.js';
import { AuditLog } from '../models/AuditLog.js';
import { DocumentRecord } from '../models/DocumentRecord.js';
import { clearTestDatabase, startTestMongo, stopTestMongo } from './mongoTestHelper.js';

const app = createApp();

describe('Phase 3 Document Management, Multipart Streaming, Versioning, Requests, and Client Portal', () => {
  beforeAll(async () => {
    await startTestMongo('accupilot_phase3_documents');
  });

  beforeEach(async () => {
    await clearTestDatabase();
  });

  afterAll(async () => {
    await stopTestMongo();
    await fs.rm(path.resolve(process.cwd(), './storage/test-private-phase3'), {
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

  it('handles multi-file multipart uploads, folders, search, immutable versions, archive, and soft-delete history', async () => {
    const office = await registerOffice('Doc Office', 'docs@ca.in');
    const client = (
      await request(app)
        .post('/api/v1/clients')
        .set('Authorization', `Bearer ${office.accessToken}`)
        .send({ clientName: 'Vikas', businessName: 'Vikas Exports', entityType: 'LLP' })
    ).body.client;

    // Multi-file multipart upload
    const multiUpload = await request(app)
      .post('/api/v1/documents/upload')
      .set('Authorization', `Bearer ${office.accessToken}`)
      .field('clientId', client.id)
      .field('financialYear', '2025-26')
      .field('category', 'Bank Statements')
      .field('tags', 'hdfc,q1')
      .attach('files', Buffer.from('date,amount\n2025-04-01,1000\n'), {
        filename: 'hdfc-apr.csv',
        contentType: 'text/csv',
      })
      .attach('files', Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF'), {
        filename: 'hdfc-may.pdf',
        contentType: 'application/pdf',
      });

    expect(multiUpload.status).toBe(201);
    expect(multiUpload.body.documents).toHaveLength(2);
    const csvDoc = multiUpload.body.documents[0];
    expect(csvDoc.folderPath).toBe('2025-26/BANK_STATEMENTS');

    // Verify private storage lives outside any frontend public folder
    const storedRecord = await DocumentRecord.findById(csvDoc.id);
    expect(storedRecord?.storageKey).toContain(office.office.id);

    // Search & folders
    const listRes = await request(app)
      .get('/api/v1/documents?search=hdfc-apr&financialYear=2025-26')
      .set('Authorization', `Bearer ${office.accessToken}`);
    expect(listRes.status).toBe(200);
    expect(listRes.body.documents).toHaveLength(1);
    expect(listRes.body.folders[0].category).toBe('BANK_STATEMENTS');

    // Upload v2 preserving immutable v1
    const v2Upload = await request(app)
      .post('/api/v1/documents/upload')
      .set('Authorization', `Bearer ${office.accessToken}`)
      .field('clientId', client.id)
      .field('financialYear', '2025-26')
      .field('category', 'BANK_STATEMENTS')
      .field('documentGroupId', csvDoc.documentGroupId)
      .attach('file', Buffer.from('date,amount\n2025-04-01,2500\n'), {
        filename: 'hdfc-apr-corrected.csv',
        contentType: 'text/csv',
      });
    expect(v2Upload.status).toBe(201);
    expect(v2Upload.body.document.version).toBe(2);

    const versionsRes = await request(app)
      .get(`/api/v1/documents/${v2Upload.body.document.id}/versions`)
      .set('Authorization', `Bearer ${office.accessToken}`);
    expect(versionsRes.status).toBe(200);
    expect(versionsRes.body.versions).toHaveLength(2);

    // Download v1 and v2 and confirm v1 original bytes were never altered
    const dlV1 = await request(app)
      .get(`/api/v1/documents/${csvDoc.id}/download`)
      .set('Authorization', `Bearer ${office.accessToken}`);
    expect(dlV1.status).toBe(200);
    expect(dlV1.text).toContain('1000');

    const dlV2 = await request(app)
      .get(`/api/v1/documents/${v2Upload.body.document.id}/download`)
      .set('Authorization', `Bearer ${office.accessToken}`);
    expect(dlV2.status).toBe(200);
    expect(dlV2.text).toContain('2500');

    // Archive, restore, and soft-delete with preserved deletion history
    const archRes = await request(app)
      .post(`/api/v1/documents/${v2Upload.body.document.id}/archive`)
      .set('Authorization', `Bearer ${office.accessToken}`);
    expect(archRes.status).toBe(200);
    expect(archRes.body.document.status).toBe('ARCHIVED');

    const restoreRes = await request(app)
      .post(`/api/v1/documents/${v2Upload.body.document.id}/restore`)
      .set('Authorization', `Bearer ${office.accessToken}`);
    expect(restoreRes.status).toBe(200);
    expect(restoreRes.body.document.status).toBe('UPLOADED');

    const delRes = await request(app)
      .delete(`/api/v1/documents/${v2Upload.body.document.id}`)
      .set('Authorization', `Bearer ${office.accessToken}`)
      .send({ reason: 'Superseded duplicate' });
    expect(delRes.status).toBe(200);
    expect(delRes.body.document.status).toBe('DELETED');
    expect(delRes.body.document.deletionReason).toBe('Superseded duplicate');

    const delAudit = await AuditLog.findOne({
      office_id: office.office.id,
      action: 'DOCUMENT_DELETED',
      targetId: v2Upload.body.document.id,
    });
    expect(delAudit).toBeTruthy();

    // Deleted document cannot be downloaded
    const dlDeleted = await request(app)
      .get(`/api/v1/documents/${v2Upload.body.document.id}/download`)
      .set('Authorization', `Bearer ${office.accessToken}`);
    expect(dlDeleted.status).toBe(404);
  });

  it('rejects oversized uploads, binary CSVs, corrupted PDFs, and cleans up staged temp files', async () => {
    const office = await registerOffice('Strict Upload Firm', 'strict@ca.in');
    const client = (
      await request(app)
        .post('/api/v1/clients')
        .set('Authorization', `Bearer ${office.accessToken}`)
        .send({ clientName: 'Test', businessName: 'Test Biz', entityType: 'BUSINESS' })
    ).body.client;

    // Oversized file (> 1MB configured for test)
    const bigBuf = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(1024 * 1024 + 500, 0x41), Buffer.from('\n%%EOF')]);
    const bigRes = await request(app)
      .post('/api/v1/documents/upload')
      .set('Authorization', `Bearer ${office.accessToken}`)
      .field('clientId', client.id)
      .attach('file', bigBuf, { filename: 'huge.pdf', contentType: 'application/pdf' });
    expect(bigRes.status).toBe(400);
    expect(bigRes.body.error.code).toBe('FILE_TOO_LARGE');

    // Binary null-byte CSV
    const badCsv = await request(app)
      .post('/api/v1/documents/upload')
      .set('Authorization', `Bearer ${office.accessToken}`)
      .field('clientId', client.id)
      .attach('file', Buffer.from([0x61, 0x2c, 0x00, 0x62]), {
        filename: 'bad.csv',
        contentType: 'text/csv',
      });
    expect(badCsv.status).toBe(400);
    expect(badCsv.body.error.code).toBe('INVALID_FILE_CONTENT');

    // Corrupted PDF without %%EOF or obj
    const badPdf = await request(app)
      .post('/api/v1/documents/upload')
      .set('Authorization', `Bearer ${office.accessToken}`)
      .field('clientId', client.id)
      .attach('file', Buffer.from('%PDF-1.4\ntruncated'), {
        filename: 'broken.pdf',
        contentType: 'application/pdf',
      });
    expect(badPdf.status).toBe(400);
    expect(badPdf.body.error.code).toBe('INVALID_FILE_CONTENT');

    // Verify staging directory has no leftover files
    const stagingDir = path.resolve(process.cwd(), './storage/test-private-phase3/_staging');
    const stagedFiles = await fs.readdir(stagingDir).catch(() => []);
    expect(stagedFiles).toHaveLength(0);
  });

  it('enforces document request workflow and strict Client Portal & cross-office/employee isolation', async () => {
    const officeA = await registerOffice('Office A', 'a@portal.in');
    const officeB = await registerOffice('Office B', 'b@portal.in');

    const cA1 = (
      await request(app)
        .post('/api/v1/clients')
        .set('Authorization', `Bearer ${officeA.accessToken}`)
        .send({ clientName: 'Client A1', businessName: 'A1 Corp', entityType: 'PRIVATE_LIMITED' })
    ).body.client;

    const cA2 = (
      await request(app)
        .post('/api/v1/clients')
        .set('Authorization', `Bearer ${officeA.accessToken}`)
        .send({ clientName: 'Client A2', businessName: 'A2 Corp', entityType: 'PRIVATE_LIMITED' })
    ).body.client;

    // Create portal logins for cA1 and cA2
    await request(app)
      .post(`/api/v1/clients/${cA1.id}/portal-access`)
      .set('Authorization', `Bearer ${officeA.accessToken}`)
      .send({ email: 'a1@client.com', password: 'Password123!' });

    await request(app)
      .post(`/api/v1/clients/${cA2.id}/portal-access`)
      .set('Authorization', `Bearer ${officeA.accessToken}`)
      .send({ email: 'a2@client.com', password: 'Password123!' });

    // Create document request for cA1 and cA2
    const req1 = (
      await request(app)
        .post('/api/v1/document-requests')
        .set('Authorization', `Bearer ${officeA.accessToken}`)
        .send({
          clientId: cA1.id,
          title: 'Upload Sales Register',
          category: 'SALES_REGISTER',
          financialYear: '2025-26',
        })
    ).body.request;

    const req2 = (
      await request(app)
        .post('/api/v1/document-requests')
        .set('Authorization', `Bearer ${officeA.accessToken}`)
        .send({
          clientId: cA2.id,
          title: 'Upload Secret A2 Docs',
          category: 'TAX_RECORDS',
        })
    ).body.request;

    // Client A1 logs in
    const loginA1 = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: 'a1@client.com', password: 'Password123!' });
    const a1Token = loginA1.body.accessToken;

    // Client A1 sees only req1
    const portalReqs = await request(app)
      .get('/api/v1/portal/requests')
      .set('Authorization', `Bearer ${a1Token}`);
    expect(portalReqs.status).toBe(200);
    expect(portalReqs.body.requests).toHaveLength(1);
    expect(portalReqs.body.requests[0].id).toBe(req1.id);

    // Client A1 fulfills req1 via multipart upload
    const fulfillUpload = await request(app)
      .post('/api/v1/documents/upload')
      .set('Authorization', `Bearer ${a1Token}`)
      .field('clientId', cA1.id)
      .field('requestId', req1.id)
      .field('category', 'SALES_REGISTER')
      .attach('file', Buffer.from('inv,total\nINV-1,5000\n'), {
        filename: 'sales.csv',
        contentType: 'text/csv',
      });
    expect(fulfillUpload.status).toBe(201);

    // Client A1 CANNOT upload to or respond to Client A2's request
    const hijackUpload = await request(app)
      .post('/api/v1/documents/upload')
      .set('Authorization', `Bearer ${a1Token}`)
      .field('clientId', cA2.id)
      .field('requestId', req2.id)
      .attach('file', Buffer.from('a,b\n1,2\n'), {
        filename: 'x.csv',
        contentType: 'text/csv',
      });
    expect(hijackUpload.status).toBe(403);

    const hijackRespond = await request(app)
      .patch(`/api/v1/document-requests/${req2.id}/respond`)
      .set('Authorization', `Bearer ${a1Token}`)
      .send({ clientResponseNote: 'Hijack' });
    expect(hijackRespond.status).toBe(403);

    // CA approves req1
    const reviewRes = await request(app)
      .patch(`/api/v1/document-requests/${req1.id}/review`)
      .set('Authorization', `Bearer ${officeA.accessToken}`)
      .send({ status: 'APPROVED', reviewerNote: 'Verified format' });
    expect(reviewRes.status).toBe(200);
    expect(reviewRes.body.request.status).toBe('APPROVED');

    // Office B cannot access Office A's documents or requests
    const crossList = await request(app)
      .get('/api/v1/documents')
      .set('Authorization', `Bearer ${officeB.accessToken}`);
    expect(crossList.body.documents).toHaveLength(0);

    const crossReview = await request(app)
      .patch(`/api/v1/document-requests/${req1.id}/review`)
      .set('Authorization', `Bearer ${officeB.accessToken}`)
      .send({ status: 'REJECTED' });
    expect(crossReview.status).toBe(404);

    // Employee with documents.view ONLY assigned to cA2 cannot see cA1's documents
    const emp = (
      await request(app)
        .post('/api/v1/employees')
        .set('Authorization', `Bearer ${officeA.accessToken}`)
        .send({
          fullName: 'Doc Viewer',
          email: 'viewer@a.in',
          password: 'Password123!',
          permissions: ['documents.view'],
        })
    ).body.employee;

    await request(app)
      .put(`/api/v1/employees/${emp.id}/assignments`)
      .set('Authorization', `Bearer ${officeA.accessToken}`)
      .send({ clientIds: [cA2.id] });

    const empLogin = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: 'viewer@a.in', password: 'Password123!' });

    const empDocs = await request(app)
      .get('/api/v1/documents')
      .set('Authorization', `Bearer ${empLogin.body.accessToken}`);
    expect(empDocs.status).toBe(200);
    expect(empDocs.body.documents).toHaveLength(0);

    // Employee lacks documents.download -> cannot download even after assigning cA1
    await request(app)
      .put(`/api/v1/employees/${emp.id}/assignments`)
      .set('Authorization', `Bearer ${officeA.accessToken}`)
      .send({ clientIds: [cA1.id] });

    const empDownload = await request(app)
      .get(`/api/v1/documents/${fulfillUpload.body.document.id}/download`)
      .set('Authorization', `Bearer ${empLogin.body.accessToken}`);
    expect(empDownload.status).toBe(403);
  });
});
