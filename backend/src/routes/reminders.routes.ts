import { Router } from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import {
  authenticate,
  requireOfficeMember,
  requirePermission,
  verifyClientAccessForId,
} from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import { EmployeeAssignment, Membership, Notification, Reminder } from '../models/index.js';
import { recordAuditLog } from '../services/auditLogService.js';
import { requireWritableSubscriptionMiddleware } from '../services/subscriptionService.js';
import { executeReminderNow } from '../services/reminderWorker.js';
import { ForbiddenError, NotFoundError } from '../utils/errors.js';

export const remindersRouter = Router();

remindersRouter.use(authenticate, requireOfficeMember, requireWritableSubscriptionMiddleware);

const createReminderSchema = z
  .object({
    clientId: z
      .string()
      .refine((v) => mongoose.isValidObjectId(v), 'Invalid clientId')
      .optional(),
    targetEmployeeId: z
      .string()
      .refine((v) => mongoose.isValidObjectId(v), 'Invalid targetEmployeeId')
      .optional(),
    recipientScope: z.enum(['CLIENT', 'EMPLOYEE', 'BOTH']).default('CLIENT'),
    category: z.enum([
      'GST_DEADLINE',
      'ITR_DEADLINE',
      'PAYMENT_REMINDER',
      'MISSING_DOCUMENTS',
      'AUDIT_TASK',
      'CLIENT_FOLLOWUP',
      'CUSTOM',
    ]),
    title: z.string().min(2).max(180),
    message: z.string().min(2).max(2000),
    channels: z.array(z.enum(['IN_APP', 'EMAIL', 'SMS', 'WHATSAPP'])).min(1).default(['IN_APP']),
    recurrence: z.enum(['NONE', 'DAILY', 'WEEKLY', 'MONTHLY', 'CUSTOM_DAYS']).default('NONE'),
    customIntervalDays: z.number().int().min(1).max(365).optional(),
    timezone: z.string().max(64).default('Asia/Kolkata'),
    nextRunAt: z.string().datetime(),
  })
  .strict();

const reminderIdParam = z.object({
  reminderId: z.string().refine((v) => mongoose.isValidObjectId(v), 'Invalid reminderId'),
});

const triggerSchema = z
  .object({
    occurrenceIso: z.string().datetime().optional(),
  })
  .strict();

function serializeReminder(r: Record<string, unknown>) {
  return {
    id: String(r._id),
    office_id: String(r.office_id),
    clientId: r.clientId ? String(r.clientId) : undefined,
    targetEmployeeId: r.targetEmployeeId ? String(r.targetEmployeeId) : undefined,
    recipientScope: r.recipientScope,
    category: r.category,
    title: r.title,
    message: r.message,
    channels: r.channels,
    recurrence: r.recurrence,
    customIntervalDays: r.customIntervalDays,
    timezone: r.timezone,
    status: r.status,
    nextRunAt: r.nextRunAt,
    lastRunAt: r.lastRunAt,
    attemptCount: r.attemptCount,
    lastError: r.lastError,
    createdAt: r.createdAt,
  };
}

remindersRouter.get('/', async (req, res, next) => {
  try {
    const filter: Record<string, unknown> = { office_id: req.auth!.officeId };

    if (req.auth!.role === 'CLIENT') {
      if (!req.auth!.clientId) {
        res.json({ reminders: [] });
        return;
      }
      filter.clientId = req.auth!.clientId;
      filter.recipientScope = { $in: ['CLIENT', 'BOTH'] };
    } else if (req.auth!.role === 'EMPLOYEE') {
      if (!req.auth!.permissions.includes('reminders.view')) {
        throw new ForbiddenError('Missing reminders.view permission');
      }
      const assignments = await EmployeeAssignment.find({
        office_id: req.auth!.officeId,
        employeeUserId: req.auth!.userId,
        isActive: true,
      }).select('clientId');
      const allowedIds = assignments.map((a) => a.clientId);
      filter.$or = [{ clientId: { $in: allowedIds } }, { targetEmployeeId: req.auth!.userId }];
    }

    const docs = await Reminder.find(filter).sort({ nextRunAt: 1 }).lean();
    res.json({
      reminders: docs.map((d) => serializeReminder(d as unknown as Record<string, unknown>)),
    });
  } catch (err) {
    next(err);
  }
});

remindersRouter.post(
  '/',
  requirePermission('reminders.create'),
  validate({ body: createReminderSchema }),
  async (req, res, next) => {
    try {
      if (req.body.clientId) {
        await verifyClientAccessForId(req, req.body.clientId);
      }
      if (req.body.targetEmployeeId) {
        const validMember = await Membership.exists({
          office_id: req.auth!.officeId,
          userId: new mongoose.Types.ObjectId(req.body.targetEmployeeId),
          status: 'ACTIVE',
        });
        if (!validMember) {
          throw new NotFoundError('Target employee not found in this office');
        }
      }

      const reminder = await Reminder.create({
        office_id: req.auth!.officeId,
        clientId: req.body.clientId ? new mongoose.Types.ObjectId(req.body.clientId) : undefined,
        targetEmployeeId: req.body.targetEmployeeId
          ? new mongoose.Types.ObjectId(req.body.targetEmployeeId)
          : undefined,
        recipientScope: req.body.recipientScope,
        category: req.body.category,
        title: req.body.title.trim(),
        message: req.body.message.trim(),
        channels: req.body.channels,
        recurrence: req.body.recurrence,
        customIntervalDays: req.body.customIntervalDays,
        timezone: req.body.timezone,
        nextRunAt: new Date(req.body.nextRunAt),
        createdByUserId: req.auth!.userId,
      });

      await recordAuditLog({
        officeId: req.auth!.officeId,
        actorUserId: req.auth!.userId,
        actorRole: req.auth!.role,
        action: 'REMINDER_CREATED',
        targetType: 'Reminder',
        targetId: String(reminder._id),
        ipAddress: req.ip,
      });

      res.status(201).json({
        reminder: serializeReminder(reminder.toObject() as unknown as Record<string, unknown>),
      });
    } catch (err) {
      next(err);
    }
  },
);

remindersRouter.post(
  '/:reminderId/pause',
  requirePermission('reminders.edit'),
  validate({ params: reminderIdParam }),
  async (req, res, next) => {
    try {
      const reminder = await Reminder.findOne({
        _id: new mongoose.Types.ObjectId(req.params.reminderId),
        office_id: req.auth!.officeId,
      });
      if (!reminder) throw new NotFoundError('Reminder not found');
      if (reminder.clientId) await verifyClientAccessForId(req, String(reminder.clientId));

      reminder.status = 'PAUSED';
      await reminder.save();

      res.json({
        reminder: serializeReminder(reminder.toObject() as unknown as Record<string, unknown>),
      });
    } catch (err) {
      next(err);
    }
  },
);

remindersRouter.post(
  '/:reminderId/resume',
  requirePermission('reminders.edit'),
  validate({ params: reminderIdParam }),
  async (req, res, next) => {
    try {
      const reminder = await Reminder.findOne({
        _id: new mongoose.Types.ObjectId(req.params.reminderId),
        office_id: req.auth!.officeId,
      });
      if (!reminder) throw new NotFoundError('Reminder not found');
      if (reminder.clientId) await verifyClientAccessForId(req, String(reminder.clientId));

      reminder.status = 'ACTIVE';
      await reminder.save();

      res.json({
        reminder: serializeReminder(reminder.toObject() as unknown as Record<string, unknown>),
      });
    } catch (err) {
      next(err);
    }
  },
);

remindersRouter.post(
  '/:reminderId/send-now',
  requirePermission('reminders.send'),
  validate({ params: reminderIdParam, body: triggerSchema.optional() }),
  async (req, res, next) => {
    try {
      const reminder = await Reminder.findOne({
        _id: new mongoose.Types.ObjectId(req.params.reminderId),
        office_id: req.auth!.officeId,
      });
      if (!reminder) throw new NotFoundError('Reminder not found');
      if (reminder.clientId) await verifyClientAccessForId(req, String(reminder.clientId));

      const occIso = (req.body as { occurrenceIso?: string } | undefined)?.occurrenceIso;
      const scheduledFor = occIso ? new Date(occIso) : reminder.nextRunAt;
      const result = await executeReminderNow(reminder, scheduledFor);

      res.json(result);
    } catch (err) {
      next(err);
    }
  },
);

remindersRouter.get('/delivery-logs', requirePermission('reminders.view'), async (req, res, next) => {
  try {
    const filter: Record<string, unknown> = { office_id: req.auth!.officeId };
    if (req.auth!.role === 'EMPLOYEE') {
      const assignments = await EmployeeAssignment.find({
        office_id: req.auth!.officeId,
        employeeUserId: req.auth!.userId,
        isActive: true,
      }).select('clientId');
      filter.$or = [
        { clientId: { $in: assignments.map((a) => a.clientId) } },
        { recipientUserId: req.auth!.userId },
      ];
    }

    const logs = await Notification.find(filter).sort({ createdAt: -1 }).limit(100).lean();
    res.json({
      logs: logs.map((l) => ({
        id: String(l._id),
        channel: l.channel,
        title: l.title,
        deliveryStatus: l.deliveryStatus,
        providerName: l.providerName,
        failureReason: l.failureReason,
        clientId: l.clientId ? String(l.clientId) : undefined,
        createdAt: l.createdAt,
      })),
    });
  } catch (err) {
    next(err);
  }
});
