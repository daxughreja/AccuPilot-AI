import fs from 'node:fs/promises';
import path from 'node:path';
import mongoose from 'mongoose';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

process.env.NODE_ENV = 'test';
process.env.PRIVATE_STORAGE_DIR = './storage/test-private';

import { createApp } from '../app.js';
import { AuditLog } from '../models/AuditLog.js';
import { Client } from '../models/Client.js';
import { User } from '../models/User.js';
import { hashPassword } from '../utils/crypto.js';
import { clearTestDatabase, startTestMongo, stopTestMongo } from './mongoTestHelper.js';

const app = createApp();

describe('Phase 1 Security, Auth, RBAC, and Multi-Tenant Isolation', () => {
  beforeAll(async () => {
    await startTestMongo('accupilot_phase1_security');
  });

  beforeEach(async () => {
    await clearTestDatabase();
  });

  afterAll(async () => {
    await stopTestMongo();
    await fs.rm(path.resolve(process.cwd(), './storage/test-private'), {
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

  it('connects to a real local MongoDB server (not mocked)', async () => {
    const info = await mongoose.connection.db!.admin().serverInfo();
    expect(info.ok).toBe(1);
    expect(String(info.version)).toMatch(/^8\./);
  });

  it('supports office registration, login, refresh rotation, reuse revocation, logout, email verification, and password reset', async () => {
    const reg = await registerOffice('Alpha Associates', 'alpha@example.com');
    expect(reg.user.emailVerified).toBe(false);
    expect(reg.verificationToken).toBeTruthy();

    // Verify email (single-use)
    const verifyRes = await request(app)
      .post('/api/v1/auth/verify-email')
      .send({ token: reg.verificationToken });
    expect(verifyRes.status).toBe(200);

    const replayVerify = await request(app)
      .post('/api/v1/auth/verify-email')
      .send({ token: reg.verificationToken });
    expect(replayVerify.status).toBe(401);

    // Login
    const loginRes = await request(app).post('/api/v1/auth/login').send({
      email: 'alpha@example.com',
      password: 'Password123!',
    });
    expect(loginRes.status).toBe(200);
    expect(loginRes.body.user.emailVerified).toBe(true);

    // Refresh
    const refreshRes = await request(app)
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: loginRes.body.refreshToken });
    expect(refreshRes.status).toBe(200);
    expect(refreshRes.body.accessToken).toBeTruthy();

    // Reusing rotated refresh token must fail AND revoke the newly issued session family
    const reuseRes = await request(app)
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: loginRes.body.refreshToken });
    expect(reuseRes.status).toBe(401);

    const compromisedAccessCheck = await request(app)
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${refreshRes.body.accessToken}`);
    expect(compromisedAccessCheck.status).toBe(401);

    // Re-login and test password reset + replay protection
    const relogin = await request(app).post('/api/v1/auth/login').send({
      email: 'alpha@example.com',
      password: 'Password123!',
    });
    expect(relogin.status).toBe(200);

    const forgotRes = await request(app)
      .post('/api/v1/auth/forgot-password')
      .send({ email: 'alpha@example.com' });
    expect(forgotRes.status).toBe(200);
    expect(forgotRes.body.resetToken).toBeTruthy();

    const resetRes = await request(app).post('/api/v1/auth/reset-password').send({
      token: forgotRes.body.resetToken,
      newPassword: 'NewPassword456!',
    });
    expect(resetRes.status).toBe(200);

    const replayReset = await request(app).post('/api/v1/auth/reset-password').send({
      token: forgotRes.body.resetToken,
      newPassword: 'AnotherPassword789!',
    });
    expect(replayReset.status).toBe(401);

    const staleMe = await request(app)
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${relogin.body.accessToken}`);
    expect(staleMe.status).toBe(401);

    const newLogin = await request(app).post('/api/v1/auth/login').send({
      email: 'alpha@example.com',
      password: 'NewPassword456!',
    });
    expect(newLogin.status).toBe(200);

    const logoutRes = await request(app)
      .post('/api/v1/auth/logout')
      .set('Authorization', `Bearer ${newLogin.body.accessToken}`)
      .send({ refreshToken: newLogin.body.refreshToken });
    expect(logoutRes.status).toBe(200);
  });

  it('prevents Office A from accessing Office B clients or downloading Office B documents', async () => {
    const officeA = await registerOffice('Office Alpha', 'owner.a@example.com');
    const officeB = await registerOffice('Office Beta', 'owner.b@example.com');

    // Office B creates a client with sensitive PAN & bank details
    const clientBRes = await request(app)
      .post('/api/v1/clients')
      .set('Authorization', `Bearer ${officeB.accessToken}`)
      .send({
        clientName: 'Beta Client',
        businessName: 'Beta Traders Pvt Ltd',
        entityType: 'PRIVATE_LIMITED',
        pan: 'ABCDE1234F',
        bankAccountNumber: '987654321012',
      });
    expect(clientBRes.status).toBe(201);
    expect(clientBRes.body.client.panMasked).toBe('******234F');
    expect(clientBRes.body.client.bankAccountMasked).toBe('********1012');

    const clientBId = clientBRes.body.client.id;

    // Office B uploads a private document
    const uploadB = await request(app)
      .post('/api/v1/documents/upload')
      .set('Authorization', `Bearer ${officeB.accessToken}`)
      .send({
        clientId: clientBId,
        fileName: 'ledger-2025.csv',
        mimeType: 'text/csv',
        contentBase64: Buffer.from('date,amount\n2025-04-01,50000\n').toString('base64'),
      });
    expect(uploadB.status).toBe(201);
    const docBId = uploadB.body.document.id;

    // Office A tries to list -> sees 0 clients
    const listA = await request(app)
      .get('/api/v1/clients')
      .set('Authorization', `Bearer ${officeA.accessToken}`);
    expect(listA.status).toBe(200);
    expect(listA.body.clients).toHaveLength(0);

    // Office A tries to read/edit/delete/reveal/create-portal on Office B's client directly (IDOR)
    const getBFromA = await request(app)
      .get(`/api/v1/clients/${clientBId}`)
      .set('Authorization', `Bearer ${officeA.accessToken}`);
    expect(getBFromA.status).toBe(404);

    const patchBFromA = await request(app)
      .patch(`/api/v1/clients/${clientBId}`)
      .set('Authorization', `Bearer ${officeA.accessToken}`)
      .send({ clientName: 'Tampered' });
    expect(patchBFromA.status).toBe(404);

    const deleteBFromA = await request(app)
      .delete(`/api/v1/clients/${clientBId}`)
      .set('Authorization', `Bearer ${officeA.accessToken}`);
    expect(deleteBFromA.status).toBe(404);

    const revealBFromA = await request(app)
      .post(`/api/v1/clients/${clientBId}/reveal-sensitive`)
      .set('Authorization', `Bearer ${officeA.accessToken}`);
    expect(revealBFromA.status).toBe(404);

    // Verify PAN & bank details are encrypted at rest in MongoDB and revealable only by Office B owner
    const storedClientB = await Client.findById(clientBId).select('+panEncrypted +bankDetailsEncrypted');
    expect(storedClientB?.panEncrypted).toBeTruthy();
    expect(storedClientB?.panEncrypted).not.toContain('ABCDE1234F');
    expect(storedClientB?.bankDetailsEncrypted).not.toContain('987654321012');

    const revealBFromB = await request(app)
      .post(`/api/v1/clients/${clientBId}/reveal-sensitive`)
      .set('Authorization', `Bearer ${officeB.accessToken}`);
    expect(revealBFromB.status).toBe(200);
    expect(revealBFromB.body.pan).toBe('ABCDE1234F');
    expect(revealBFromB.body.bankAccountNumber).toBe('987654321012');

    const revealAudit = await AuditLog.findOne({
      office_id: officeB.office.id,
      action: 'SENSITIVE_FIELD_REVEAL',
      targetId: clientBId,
    });
    expect(revealAudit).toBeTruthy();

    // Office A cannot modify employees in Office B
    const empB = await request(app)
      .post('/api/v1/employees')
      .set('Authorization', `Bearer ${officeB.accessToken}`)
      .send({
        fullName: 'Beta Emp',
        email: 'emp.b@example.com',
        password: 'Password123!',
        permissions: ['clients.view'],
      });
    expect(empB.status).toBe(201);

    const crossOfficeEmpPatch = await request(app)
      .patch(`/api/v1/employees/${empB.body.employee.id}/permissions`)
      .set('Authorization', `Bearer ${officeA.accessToken}`)
      .send({ permissions: ['clients.view'] });
    expect(crossOfficeEmpPatch.status).toBe(404);

    // Office A tries spoofing x-office-id header -> 403 Forbidden
    const spoofHeader = await request(app)
      .get(`/api/v1/clients/${clientBId}`)
      .set('Authorization', `Bearer ${officeA.accessToken}`)
      .set('x-office-id', officeB.office.id);
    expect(spoofHeader.status).toBe(403);

    // Office A tries downloading Office B's document -> 404
    const downloadBFromA = await request(app)
      .get(`/api/v1/documents/${docBId}/download`)
      .set('Authorization', `Bearer ${officeA.accessToken}`);
    expect(downloadBFromA.status).toBe(404);
  });

  it('enforces dual-gate employee permissions and assigned-client boundaries with immediate revocation', async () => {
    const office = await registerOffice('Audit Firm', 'ca@auditfirm.com');

    // Create Client 1 and Client 2
    const c1 = (
      await request(app)
        .post('/api/v1/clients')
        .set('Authorization', `Bearer ${office.accessToken}`)
        .send({ clientName: 'Client One', businessName: 'One Corp', entityType: 'LLP' })
    ).body.client;

    const c2 = (
      await request(app)
        .post('/api/v1/clients')
        .set('Authorization', `Bearer ${office.accessToken}`)
        .send({ clientName: 'Client Two', businessName: 'Two Corp', entityType: 'LLP' })
    ).body.client;

    // Upload document for Client 2
    const doc2 = (
      await request(app)
        .post('/api/v1/documents/upload')
        .set('Authorization', `Bearer ${office.accessToken}`)
        .send({
          clientId: c2.id,
          fileName: 'c2-bank.csv',
          mimeType: 'text/csv',
          contentBase64: Buffer.from('tx,amt\n1,100').toString('base64'),
        })
    ).body.document;

    // Create Employee with clients.view and documents.download
    const empRes = await request(app)
      .post('/api/v1/employees')
      .set('Authorization', `Bearer ${office.accessToken}`)
      .send({
        fullName: 'Junior Auditor',
        email: 'junior@auditfirm.com',
        password: 'EmpPassword123!',
        permissions: ['clients.view', 'documents.download'],
      });
    expect(empRes.status).toBe(201);
    const empId = empRes.body.employee.id;

    // Assign ONLY Client 1 to Employee
    const assignRes = await request(app)
      .post(`/api/v1/employees/${empId}/assignments`)
      .set('Authorization', `Bearer ${office.accessToken}`)
      .send({ clientId: c1.id });
    expect(assignRes.status).toBe(201);

    // Employee logs in
    const empLogin = await request(app).post('/api/v1/auth/login').send({
      email: 'junior@auditfirm.com',
      password: 'EmpPassword123!',
    });
    expect(empLogin.status).toBe(200);
    const empToken = empLogin.body.accessToken;

    // Employee can view Client 1
    const listEmp = await request(app)
      .get('/api/v1/clients')
      .set('Authorization', `Bearer ${empToken}`);
    expect(listEmp.status).toBe(200);
    expect(listEmp.body.clients.map((x: { id: string }) => x.id)).toEqual([c1.id]);

    // Assigned employee WITHOUT edit/delete/owner privileges cannot mutate or reveal Client 1
    const empEditC1 = await request(app)
      .patch(`/api/v1/clients/${c1.id}`)
      .set('Authorization', `Bearer ${empToken}`)
      .send({ clientName: 'Unauthorized Edit' });
    expect(empEditC1.status).toBe(403);

    const empDeleteC1 = await request(app)
      .delete(`/api/v1/clients/${c1.id}`)
      .set('Authorization', `Bearer ${empToken}`);
    expect(empDeleteC1.status).toBe(403);

    const empRevealC1 = await request(app)
      .post(`/api/v1/clients/${c1.id}/reveal-sensitive`)
      .set('Authorization', `Bearer ${empToken}`);
    expect(empRevealC1.status).toBe(403);

    // Employee CANNOT access unassigned Client 2 or download Client 2's document
    const getC2 = await request(app)
      .get(`/api/v1/clients/${c2.id}`)
      .set('Authorization', `Bearer ${empToken}`);
    expect(getC2.status).toBe(403);

    const downloadDoc2 = await request(app)
      .get(`/api/v1/documents/${doc2.id}/download`)
      .set('Authorization', `Bearer ${empToken}`);
    expect(downloadDoc2.status).toBe(403);

    // Employee CANNOT escalate their own permissions
    const escalate = await request(app)
      .patch(`/api/v1/employees/${empId}/permissions`)
      .set('Authorization', `Bearer ${empToken}`)
      .send({ permissions: ['clients.view', 'clients.delete', 'settings.manage'] });
    expect(escalate.status).toBe(403);

    // Remove Client 1 assignment -> immediately revokes access
    const revokeAssign = await request(app)
      .delete(`/api/v1/employees/${empId}/assignments/${c1.id}`)
      .set('Authorization', `Bearer ${office.accessToken}`);
    expect(revokeAssign.status).toBe(200);

    const getC1AfterRevoke = await request(app)
      .get(`/api/v1/clients/${c1.id}`)
      .set('Authorization', `Bearer ${empToken}`);
    expect(getC1AfterRevoke.status).toBe(403);

    // Re-assign Client 1, then deactivate employee -> immediately invalidates existing token
    await request(app)
      .post(`/api/v1/employees/${empId}/assignments`)
      .set('Authorization', `Bearer ${office.accessToken}`)
      .send({ clientId: c1.id });

    const deactivate = await request(app)
      .patch(`/api/v1/employees/${empId}/status`)
      .set('Authorization', `Bearer ${office.accessToken}`)
      .send({ status: 'DEACTIVATED' });
    expect(deactivate.status).toBe(200);

    const empAfterDeactivate = await request(app)
      .get('/api/v1/clients')
      .set('Authorization', `Bearer ${empToken}`);
    expect(empAfterDeactivate.status).toBe(401);
  });

  it('isolates Client A from Client B and prevents Super Admin from automatically reading private client financial documents', async () => {
    const office = await registerOffice('Tax Partners', 'partner@tax.com');

    const cA = (
      await request(app)
        .post('/api/v1/clients')
        .set('Authorization', `Bearer ${office.accessToken}`)
        .send({ clientName: 'Client A', businessName: 'Alpha Co', entityType: 'INDIVIDUAL' })
    ).body.client;

    const cB = (
      await request(app)
        .post('/api/v1/clients')
        .set('Authorization', `Bearer ${office.accessToken}`)
        .send({ clientName: 'Client B', businessName: 'Beta Co', entityType: 'INDIVIDUAL' })
    ).body.client;

    const docB = (
      await request(app)
        .post('/api/v1/documents/upload')
        .set('Authorization', `Bearer ${office.accessToken}`)
        .send({
          clientId: cB.id,
          fileName: 'secret-b.pdf',
          mimeType: 'application/pdf',
          contentBase64: Buffer.from('%PDF-1.4\nsecret').toString('base64'),
        })
    ).body.document;

    // Create portal user for Client A
    const portalRes = await request(app)
      .post(`/api/v1/clients/${cA.id}/portal-access`)
      .set('Authorization', `Bearer ${office.accessToken}`)
      .send({ email: 'client.a@portal.com', password: 'ClientPassword123!' });
    expect(portalRes.status).toBe(201);

    const clientALogin = await request(app).post('/api/v1/auth/login').send({
      email: 'client.a@portal.com',
      password: 'ClientPassword123!',
    });
    expect(clientALogin.status).toBe(200);

    // Client A sees only Client A
    const clientAList = await request(app)
      .get('/api/v1/clients')
      .set('Authorization', `Bearer ${clientALogin.body.accessToken}`);
    expect(clientAList.status).toBe(200);
    expect(clientAList.body.clients).toHaveLength(1);
    expect(clientAList.body.clients[0].id).toBe(cA.id);

    // Client A cannot access Client B or Client B's document
    const clientAGetB = await request(app)
      .get(`/api/v1/clients/${cB.id}`)
      .set('Authorization', `Bearer ${clientALogin.body.accessToken}`);
    expect(clientAGetB.status).toBe(403);

    const clientADownloadB = await request(app)
      .get(`/api/v1/documents/${docB.id}/download`)
      .set('Authorization', `Bearer ${clientALogin.body.accessToken}`);
    expect(clientADownloadB.status).toBe(403);

    // Create Super Admin and verify they CANNOT read office clients or download private documents
    await User.create({
      email: 'superadmin@accupilot.ai',
      passwordHash: await hashPassword('SuperSecret123!'),
      fullName: 'Platform Super Admin',
      userType: 'SUPER_ADMIN',
      isActive: true,
      emailVerified: true,
      sessionVersion: 1,
    });

    const superLogin = await request(app).post('/api/v1/auth/login').send({
      email: 'superadmin@accupilot.ai',
      password: 'SuperSecret123!',
    });
    expect(superLogin.status).toBe(200);

    const superGetClients = await request(app)
      .get('/api/v1/clients')
      .set('Authorization', `Bearer ${superLogin.body.accessToken}`);
    expect(superGetClients.status).toBe(403);

    const superDownloadDoc = await request(app)
      .get(`/api/v1/documents/${docB.id}/download`)
      .set('Authorization', `Bearer ${superLogin.body.accessToken}`);
    expect(superDownloadDoc.status).toBe(403);

    const superSpoofOfficeHeader = await request(app)
      .get(`/api/v1/documents/${docB.id}/download`)
      .set('Authorization', `Bearer ${superLogin.body.accessToken}`)
      .set('x-office-id', office.office.id);
    expect(superSpoofOfficeHeader.status).toBe(403);
  });

  it('rejects mass assignment, privilege escalation on registration, NoSQL injection, and spoofed file signatures', async () => {
    const office = await registerOffice('Safe Firm', 'safe@firm.com');

    // Attempt self-assignment of SUPER_ADMIN during office registration
    const adminReg = await request(app).post('/api/v1/auth/register-office').send({
      officeName: 'Evil Firm',
      caName: 'Evil CA',
      email: 'evil@firm.com',
      password: 'Password123!',
      userType: 'SUPER_ADMIN',
    });
    expect(adminReg.status).toBe(400);

    // Attempt mass assignment of office_id on client creation
    const massAssign = await request(app)
      .post('/api/v1/clients')
      .set('Authorization', `Bearer ${office.accessToken}`)
      .send({
        clientName: 'Legit Client',
        businessName: 'Legit Biz',
        entityType: 'PROPRIETORSHIP',
        office_id: '507f1f77bcf86cd799439011',
      });
    expect(massAssign.status).toBe(400);

    // Create legitimate client for file validation check
    const legitClient = (
      await request(app)
        .post('/api/v1/clients')
        .set('Authorization', `Bearer ${office.accessToken}`)
        .send({ clientName: 'File Client', businessName: 'File Biz', entityType: 'LLP' })
    ).body.client;

    // Reject executable MZ header disguised as PDF
    const fakePdf = await request(app)
      .post('/api/v1/documents/upload')
      .set('Authorization', `Bearer ${office.accessToken}`)
      .send({
        clientId: legitClient.id,
        fileName: 'malware.pdf',
        mimeType: 'application/pdf',
        contentBase64: Buffer.from('MZ\x90\x00not-a-pdf').toString('base64'),
      });
    expect(fakePdf.status).toBe(400);
    expect(fakePdf.body.error.code).toBe('INVALID_FILE_SIGNATURE');

    // Attempt NoSQL injection on login email
    const nosqlLogin = await request(app)
      .post('/api/v1/auth/login')
      .send({
        email: { $gt: '' },
        password: 'Password123!',
      });
    expect(nosqlLogin.status).toBe(400);
  });
});
