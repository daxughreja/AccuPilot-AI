import fs from 'node:fs/promises';
import path from 'node:path';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

process.env.NODE_ENV = 'test';
process.env.PRIVATE_STORAGE_DIR = './storage/test-private-phase2';

import { createApp } from '../app.js';
import { clearTestDatabase, startTestMongo, stopTestMongo } from './mongoTestHelper.js';

const app = createApp();

// Minimal valid 1x1 PNG header + bytes
const MINIMAL_PNG_B64 = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]).toString('base64');

describe('Phase 2 Office, Employee, and Client Management', () => {
  beforeAll(async () => {
    await startTestMongo('accupilot_phase2_management');
  });

  beforeEach(async () => {
    await clearTestDatabase();
  });

  afterAll(async () => {
    await stopTestMongo();
    await fs.rm(path.resolve(process.cwd(), './storage/test-private-phase2'), {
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

  it('manages office profile, settings, private logo upload/fetch, and scoped dashboard stats', async () => {
    const officeA = await registerOffice('Deshmukh & Co', 'deshmukh@ca.in');
    const officeB = await registerOffice('Mehta & Associates', 'mehta@ca.in');

    // Update Office A profile & notification preferences
    const patchRes = await request(app)
      .patch('/api/v1/office/profile')
      .set('Authorization', `Bearer ${officeA.accessToken}`)
      .send({
        name: 'Deshmukh Chartered Accountants',
        financialYear: '2026-27',
        timezone: 'Asia/Kolkata',
        settings: {
          requireTwoStepAuditApproval: true,
          aiExternalEnabled: false,
        },
        notificationPreferences: {
          emailEnabled: true,
          inAppEnabled: true,
          smsEnabled: false,
          whatsappEnabled: false,
        },
      });
    expect(patchRes.status).toBe(200);
    expect(patchRes.body.office.name).toBe('Deshmukh Chartered Accountants');
    expect(patchRes.body.office.financialYear).toBe('2026-27');

    // Upload private logo & fetch it
    const logoUp = await request(app)
      .post('/api/v1/office/logo')
      .set('Authorization', `Bearer ${officeA.accessToken}`)
      .send({
        fileName: 'logo.png',
        mimeType: 'image/png',
        contentBase64: MINIMAL_PNG_B64,
      });
    expect(logoUp.status).toBe(200);
    expect(logoUp.body.hasLogo).toBe(true);

    const logoGetA = await request(app)
      .get('/api/v1/office/logo')
      .set('Authorization', `Bearer ${officeA.accessToken}`);
    expect(logoGetA.status).toBe(200);
    expect(logoGetA.headers['content-type']).toContain('image/png');

    // Office B has no logo and cannot read Office A's logo
    const logoGetB = await request(app)
      .get('/api/v1/office/logo')
      .set('Authorization', `Bearer ${officeB.accessToken}`);
    expect(logoGetB.status).toBe(404);

    // Dashboard metrics stay strictly isolated
    await request(app)
      .post('/api/v1/clients')
      .set('Authorization', `Bearer ${officeA.accessToken}`)
      .send({ clientName: 'A1', businessName: 'A1 LLP', entityType: 'LLP' });

    const dashA = await request(app)
      .get('/api/v1/office/dashboard')
      .set('Authorization', `Bearer ${officeA.accessToken}`);
    expect(dashA.status).toBe(200);
    expect(dashA.body.metrics.activeClients).toBe(1);

    const dashB = await request(app)
      .get('/api/v1/office/dashboard')
      .set('Authorization', `Bearer ${officeB.accessToken}`);
    expect(dashB.status).toBe(200);
    expect(dashB.body.metrics.activeClients).toBe(0);
  });

  it('supports employee invitation, token acceptance, profile update, activity tracking, and assignment syncing', async () => {
    const office = await registerOffice('Apex CA', 'owner@apex.in');

    const c1 = (
      await request(app)
        .post('/api/v1/clients')
        .set('Authorization', `Bearer ${office.accessToken}`)
        .send({ clientName: 'Client 1', businessName: 'Alpha Traders', entityType: 'PROPRIETORSHIP' })
    ).body.client;

    const c2 = (
      await request(app)
        .post('/api/v1/clients')
        .set('Authorization', `Bearer ${office.accessToken}`)
        .send({ clientName: 'Client 2', businessName: 'Beta Industries', entityType: 'PRIVATE_LIMITED' })
    ).body.client;

    // Invite employee assigned only to Client 1
    const inviteRes = await request(app)
      .post('/api/v1/employees/invite')
      .set('Authorization', `Bearer ${office.accessToken}`)
      .send({
        fullName: 'Riya Shah',
        email: 'riya@apex.in',
        designation: 'Senior Article',
        permissions: ['clients.view', 'documents.view'],
        clientIds: [c1.id],
      });
    expect(inviteRes.status).toBe(201);
    expect(inviteRes.body.inviteToken).toBeTruthy();
    const empId = inviteRes.body.employee.id;

    // Accept invite
    const acceptRes = await request(app).post('/api/v1/auth/accept-invite').send({
      token: inviteRes.body.inviteToken,
      password: 'RiyaPassword123!',
    });
    expect(acceptRes.status).toBe(200);
    const empToken = acceptRes.body.accessToken;

    // Replay invite fails
    const replayRes = await request(app).post('/api/v1/auth/accept-invite').send({
      token: inviteRes.body.inviteToken,
      password: 'RiyaPassword123!',
    });
    expect(replayRes.status).toBe(401);

    // Dashboard for employee only counts Client 1
    const empDash = await request(app)
      .get('/api/v1/office/dashboard')
      .set('Authorization', `Bearer ${empToken}`);
    expect(empDash.status).toBe(200);
    expect(empDash.body.metrics.activeClients).toBe(1);

    // Owner updates employee profile & syncs assignments to Client 2 only (revoking Client 1)
    const profilePatch = await request(app)
      .patch(`/api/v1/employees/${empId}/profile`)
      .set('Authorization', `Bearer ${office.accessToken}`)
      .send({ designation: 'Audit Manager' });
    expect(profilePatch.status).toBe(200);
    expect(profilePatch.body.employee.designation).toBe('Audit Manager');

    const syncRes = await request(app)
      .put(`/api/v1/employees/${empId}/assignments`)
      .set('Authorization', `Bearer ${office.accessToken}`)
      .send({ clientIds: [c2.id] });
    expect(syncRes.status).toBe(200);
    expect(syncRes.body.assignedClientIds).toEqual([c2.id]);

    // Client 1 is immediately denied; Client 2 is allowed
    const checkC1 = await request(app)
      .get(`/api/v1/clients/${c1.id}`)
      .set('Authorization', `Bearer ${empToken}`);
    expect(checkC1.status).toBe(403);

    const checkC2 = await request(app)
      .get(`/api/v1/clients/${c2.id}`)
      .set('Authorization', `Bearer ${empToken}`);
    expect(checkC2.status).toBe(200);

    // Employee activity log shows invite acceptance
    const activityRes = await request(app)
      .get(`/api/v1/employees/${empId}/activity`)
      .set('Authorization', `Bearer ${office.accessToken}`);
    expect(activityRes.status).toBe(200);
    expect(
      activityRes.body.activity.some((a: { action: string }) => a.action === 'EMPLOYEE_INVITE_ACCEPTED'),
    ).toBe(true);
  });

  it('supports client search, filters, pagination, archive/restore, and multi-employee assignment', async () => {
    const office = await registerOffice('Search Firm', 'search@firm.in');

    const emp = (
      await request(app)
        .post('/api/v1/employees')
        .set('Authorization', `Bearer ${office.accessToken}`)
        .send({
          fullName: 'Amit Patel',
          email: 'amit@firm.in',
          password: 'Password123!',
          permissions: ['clients.view'],
        })
    ).body.employee;

    const c1 = (
      await request(app)
        .post('/api/v1/clients')
        .set('Authorization', `Bearer ${office.accessToken}`)
        .send({
          clientName: 'Suresh',
          businessName: 'Zenith Textiles Pvt Ltd',
          entityType: 'PRIVATE_LIMITED',
          financialYear: '2025-26',
          gstin: '24AAACZ1234A1Z5',
        })
    ).body.client;

    await request(app)
      .post('/api/v1/clients')
      .set('Authorization', `Bearer ${office.accessToken}`)
      .send({
        clientName: 'Ramesh',
        businessName: 'Kiran Medicals',
        entityType: 'PROPRIETORSHIP',
        financialYear: '2024-25',
      });

    // Assign employee via client-side assignment endpoint
    const assignRes = await request(app)
      .put(`/api/v1/clients/${c1.id}/assignments`)
      .set('Authorization', `Bearer ${office.accessToken}`)
      .send({ employeeIds: [emp.id] });
    expect(assignRes.status).toBe(200);

    // Search & filter
    const searchRes = await request(app)
      .get('/api/v1/clients?search=Zenith&entityType=PRIVATE_LIMITED&page=1&limit=10')
      .set('Authorization', `Bearer ${office.accessToken}`);
    expect(searchRes.status).toBe(200);
    expect(searchRes.body.clients).toHaveLength(1);
    expect(searchRes.body.pagination.total).toBe(1);
    expect(searchRes.body.clients[0].assignedEmployees).toHaveLength(1);

    // Archive & restore
    const archRes = await request(app)
      .delete(`/api/v1/clients/${c1.id}`)
      .set('Authorization', `Bearer ${office.accessToken}`);
    expect(archRes.status).toBe(200);

    const activeList = await request(app)
      .get('/api/v1/clients?status=ACTIVE')
      .set('Authorization', `Bearer ${office.accessToken}`);
    expect(activeList.body.clients).toHaveLength(1);

    const restoreRes = await request(app)
      .post(`/api/v1/clients/${c1.id}/restore`)
      .set('Authorization', `Bearer ${office.accessToken}`);
    expect(restoreRes.status).toBe(200);
    expect(restoreRes.body.client.status).toBe('ACTIVE');
  });
});
