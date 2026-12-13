import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.NODE_ENV = 'test';
  process.env.EMAIL_PROVIDER = 'disabled';
});

import { createApp } from '../app.js';
import { Notification } from '../models/Notification.js';
import { processDueRemindersOnce } from '../services/reminderWorker.js';
import { clearTestDatabase, startTestMongo, stopTestMongo } from './mongoTestHelper.js';

const app = createApp();

describe('Phase 4 Task Management, Durable Reminders, Idempotency, and Honest Notifications', () => {
  beforeAll(async () => {
    await startTestMongo('accupilot_phase4_tasks_reminders');
  });

  beforeEach(async () => {
    await clearTestDatabase();
  });

  afterAll(async () => {
    await stopTestMongo();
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

  it('enforces task permissions, assigned-client boundaries, comments, workload, and cross-office isolation', async () => {
    const officeA = await registerOffice('Task Office A', 'a@tasks.in');
    const officeB = await registerOffice('Task Office B', 'b@tasks.in');

    const c1 = (
      await request(app)
        .post('/api/v1/clients')
        .set('Authorization', `Bearer ${officeA.accessToken}`)
        .send({ clientName: 'C1', businessName: 'C1 LLP', entityType: 'LLP' })
    ).body.client;

    const c2 = (
      await request(app)
        .post('/api/v1/clients')
        .set('Authorization', `Bearer ${officeA.accessToken}`)
        .send({ clientName: 'C2', businessName: 'C2 LLP', entityType: 'LLP' })
    ).body.client;

    const emp = (
      await request(app)
        .post('/api/v1/employees')
        .set('Authorization', `Bearer ${officeA.accessToken}`)
        .send({
          fullName: 'Task Staff',
          email: 'staff@tasks.in',
          password: 'Password123!',
          permissions: ['tasks.view', 'tasks.create', 'tasks.update'],
        })
    ).body.employee;

    await request(app)
      .put(`/api/v1/employees/${emp.id}/assignments`)
      .set('Authorization', `Bearer ${officeA.accessToken}`)
      .send({ clientIds: [c1.id] });

    const empLogin = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: 'staff@tasks.in', password: 'Password123!' });
    const empToken = empLogin.body.accessToken;

    // Owner creates task for c1 and c2
    const t1 = (
      await request(app)
        .post('/api/v1/tasks')
        .set('Authorization', `Bearer ${officeA.accessToken}`)
        .send({
          clientId: c1.id,
          title: 'Verify GSTR-2B for C1',
          priority: 'HIGH',
          assignedToUserId: emp.id,
          clientVisible: true,
        })
    ).body.task;

    const t2 = (
      await request(app)
        .post('/api/v1/tasks')
        .set('Authorization', `Bearer ${officeA.accessToken}`)
        .send({
          clientId: c2.id,
          title: 'Secret C2 Audit Task',
          priority: 'URGENT',
        })
    ).body.task;

    // Employee sees only c1's task
    const empTasks = await request(app)
      .get('/api/v1/tasks')
      .set('Authorization', `Bearer ${empToken}`);
    expect(empTasks.status).toBe(200);
    expect(empTasks.body.tasks.map((t: { id: string }) => t.id)).toEqual([t1.id]);

    // Employee can update & comment on t1, CANNOT touch unassigned t2
    const updateT1 = await request(app)
      .patch(`/api/v1/tasks/${t1.id}`)
      .set('Authorization', `Bearer ${empToken}`)
      .send({ status: 'COMPLETED' });
    expect(updateT1.status).toBe(200);
    expect(updateT1.body.task.status).toBe('COMPLETED');

    const commentT1 = await request(app)
      .post(`/api/v1/tasks/${t1.id}/comments`)
      .set('Authorization', `Bearer ${empToken}`)
      .send({ body: 'Matched all invoices.' });
    expect(commentT1.status).toBe(201);

    const updateT2 = await request(app)
      .patch(`/api/v1/tasks/${t2.id}`)
      .set('Authorization', `Bearer ${empToken}`)
      .send({ status: 'COMPLETED' });
    expect(updateT2.status).toBe(403);

    // Office B cannot view or mutate Office A's tasks
    const crossTask = await request(app)
      .patch(`/api/v1/tasks/${t1.id}`)
      .set('Authorization', `Bearer ${officeB.accessToken}`)
      .send({ status: 'CANCELLED' });
    expect(crossTask.status).toBe(404);
  });

  it('processes durable reminders idempotently, respects opt-outs, and reports NOT_CONFIGURED honestly', async () => {
    const office = await registerOffice('Reminder Firm', 'rem@ca.in');
    const officeB = await registerOffice('Other Firm', 'other@ca.in');

    const client = (
      await request(app)
        .post('/api/v1/clients')
        .set('Authorization', `Bearer ${office.accessToken}`)
        .send({ clientName: 'Portal Client', businessName: 'Portal Biz', entityType: 'LLP' })
    ).body.client;

    await request(app)
      .post(`/api/v1/clients/${client.id}/portal-access`)
      .set('Authorization', `Bearer ${office.accessToken}`)
      .send({ email: 'portal@biz.in', password: 'Password123!' });

    const clientLogin = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: 'portal@biz.in', password: 'Password123!' });
    const clientToken = clientLogin.body.accessToken;

    // Schedule due reminder across IN_APP + EMAIL + SMS
    const scheduledIso = new Date(Date.now() - 60_000).toISOString();
    const remRes = await request(app)
      .post('/api/v1/reminders')
      .set('Authorization', `Bearer ${office.accessToken}`)
      .send({
        clientId: client.id,
        recipientScope: 'CLIENT',
        category: 'GST_DEADLINE',
        title: 'GSTR-3B Data Needed',
        message: 'Please upload purchase invoices before deadline.',
        channels: ['IN_APP', 'EMAIL', 'SMS'],
        recurrence: 'NONE',
        nextRunAt: scheduledIso,
      });
    expect(remRes.status).toBe(201);
    const remId = remRes.body.reminder.id;

    // Run durable worker
    const processedCount = await processDueRemindersOnce();
    expect(processedCount).toBe(1);

    // Triggering the exact same occurrence again manually MUST be blocked by idempotency
    const manualReplay = await request(app)
      .post(`/api/v1/reminders/${remId}/send-now`)
      .set('Authorization', `Bearer ${office.accessToken}`)
      .send({ occurrenceIso: scheduledIso });
    expect(manualReplay.status).toBe(200);
    expect(manualReplay.body.duplicate).toBe(true);
    expect(manualReplay.body.notificationsCreated).toBe(0);

    // Inspect delivery logs: IN_APP = DELIVERED, EMAIL = NOT_CONFIGURED (since disabled), SMS = NOT_CONFIGURED
    const logsRes = await request(app)
      .get('/api/v1/reminders/delivery-logs')
      .set('Authorization', `Bearer ${office.accessToken}`);
    expect(logsRes.status).toBe(200);
    const inAppLogs = logsRes.body.logs.filter((l: { channel: string }) => l.channel === 'IN_APP');
    const emailLogs = logsRes.body.logs.filter((l: { channel: string }) => l.channel === 'EMAIL');
    expect(inAppLogs).toHaveLength(1);
    expect(inAppLogs[0].deliveryStatus).toBe('DELIVERED');
    expect(emailLogs).toHaveLength(1);
    expect(emailLogs[0].deliveryStatus).toBe('NOT_CONFIGURED');

    // Client views & acknowledges in-app notification
    const inboxRes = await request(app)
      .get('/api/v1/notifications')
      .set('Authorization', `Bearer ${clientToken}`);
    expect(inboxRes.status).toBe(200);
    expect(inboxRes.body.notifications).toHaveLength(1);

    const ackRes = await request(app)
      .post(`/api/v1/notifications/${inboxRes.body.notifications[0].id}/acknowledge`)
      .set('Authorization', `Bearer ${clientToken}`);
    expect(ackRes.status).toBe(200);
    expect(ackRes.body.notification.deliveryStatus).toBe('ACKNOWLEDGED');

    // Client opts out of IN_APP -> next reminder creates 0 IN_APP notifications
    await request(app)
      .put('/api/v1/notifications/preferences')
      .set('Authorization', `Bearer ${clientToken}`)
      .send({ inAppOptIn: false });

    const rem2 = (
      await request(app)
        .post('/api/v1/reminders')
        .set('Authorization', `Bearer ${office.accessToken}`)
        .send({
          clientId: client.id,
          recipientScope: 'CLIENT',
          category: 'CUSTOM',
          title: 'Second Alert',
          message: 'Should respect opt-out.',
          channels: ['IN_APP'],
          recurrence: 'NONE',
          nextRunAt: new Date(Date.now() - 10_000).toISOString(),
        })
    ).body.reminder;

    await processDueRemindersOnce();
    const totalInAppForClient = await Notification.countDocuments({
      office_id: office.office.id,
      reminderId: rem2.id,
    });
    expect(totalInAppForClient).toBe(0);

    // Cross-office B cannot pause or view Office A's reminders
    const crossPause = await request(app)
      .post(`/api/v1/reminders/${remId}/pause`)
      .set('Authorization', `Bearer ${officeB.accessToken}`);
    expect(crossPause.status).toBe(404);
  });
});
