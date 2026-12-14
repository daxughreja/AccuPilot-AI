import { Router } from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import {
  authenticate,
  requireOfficeMember,
  requireOwner,
  requirePermission,
  verifyClientAccessForId,
} from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import {
  CalendarEvent,
  EmployeeAssignment,
  Membership,
  Office,
  Reminder,
} from '../models/index.js';
import { recordAuditLog } from '../services/auditLogService.js';
import { requireWritableSubscriptionMiddleware } from '../services/subscriptionService.js';
import { ForbiddenError, NotFoundError } from '../utils/errors.js';

export const calendarRouter = Router();

calendarRouter.use(authenticate, requireOfficeMember, requireWritableSubscriptionMiddleware);

function requireCalendarRead(req: Parameters<typeof verifyClientAccessForId>[0]) {
  if (req.auth?.role === 'CA_OWNER' || req.auth?.role === 'CLIENT') return;
  const p = req.auth?.permissions || [];
  if (!p.includes('reminders.view') && !p.includes('tasks.view')) {
    throw new ForbiddenError('Missing reminders.view or tasks.view permission');
  }
}

const createEventSchema = z
  .object({
    clientId: z
      .string()
      .refine((v) => mongoose.isValidObjectId(v), 'Invalid clientId')
      .optional(),
    title: z.string().min(2).max(200),
    description: z.string().max(2000).optional(),
    category: z.enum(['GST', 'ITR', 'TAX', 'PAYMENT', 'AUDIT', 'CUSTOM']),
    dueDate: z.string().datetime(),
    priority: z.enum(['LOW', 'MEDIUM', 'HIGH', 'URGENT']).default('MEDIUM'),
    assignedEmployeeId: z
      .string()
      .refine((v) => mongoose.isValidObjectId(v), 'Invalid assignedEmployeeId')
      .optional(),
    recurrence: z.enum(['NONE', 'MONTHLY', 'QUARTERLY', 'YEARLY']).default('NONE'),
    deadlineVerifiedByCa: z.boolean().optional(),
    createReminder: z.boolean().default(false),
    reminderChannels: z
      .array(z.enum(['IN_APP', 'EMAIL', 'SMS', 'WHATSAPP']))
      .default(['IN_APP']),
  })
  .strict();

const updateEventSchema = z
  .object({
    title: z.string().min(2).max(200).optional(),
    description: z.string().max(2000).optional(),
    dueDate: z.string().datetime().optional(),
    priority: z.enum(['LOW', 'MEDIUM', 'HIGH', 'URGENT']).optional(),
    status: z.enum(['UPCOMING', 'OVERDUE', 'COMPLETED', 'CANCELLED']).optional(),
    assignedEmployeeId: z
      .string()
      .refine((v) => mongoose.isValidObjectId(v), 'Invalid assignedEmployeeId')
      .nullable()
      .optional(),
    recurrence: z.enum(['NONE', 'MONTHLY', 'QUARTERLY', 'YEARLY']).optional(),
    deadlineVerifiedByCa: z.boolean().optional(),
  })
  .strict();

const eventIdParam = z.object({
  eventId: z.string().refine((v) => mongoose.isValidObjectId(v), 'Invalid eventId'),
});

calendarRouter.get('/events', async (req, res, next) => {
  try {
    requireCalendarRead(req);
    const filter: Record<string, unknown> = { office_id: req.auth!.officeId };

    if (typeof req.query.category === 'string' && req.query.category) {
      filter.category = req.query.category;
    }
    if (typeof req.query.status === 'string' && req.query.status) {
      filter.status = req.query.status;
    }
    if (typeof req.query.startDate === 'string' || typeof req.query.endDate === 'string') {
      const range: Record<string, Date> = {};
      if (typeof req.query.startDate === 'string' && req.query.startDate) {
        range.$gte = new Date(req.query.startDate);
      }
      if (typeof req.query.endDate === 'string' && req.query.endDate) {
        range.$lte = new Date(req.query.endDate);
      }
      filter.dueDate = range;
    }

    const clientIdQ = typeof req.query.clientId === 'string' ? req.query.clientId : undefined;
    if (req.auth!.role === 'CLIENT') {
      if (!req.auth!.clientId) {
        res.json({ events: [] });
        return;
      }
      filter.clientId = req.auth!.clientId;
    } else if (req.auth!.role === 'EMPLOYEE') {
      const assignments = await EmployeeAssignment.find({
        office_id: req.auth!.officeId,
        employeeUserId: req.auth!.userId,
        isActive: true,
      }).select('clientId');
      const allowedIds = assignments.map((a) => a.clientId);
      if (clientIdQ) {
        if (!mongoose.isValidObjectId(clientIdQ)) throw new NotFoundError('Client not found');
        const cid = new mongoose.Types.ObjectId(clientIdQ);
        if (!allowedIds.some((id) => id.equals(cid))) {
          throw new ForbiddenError('You are not assigned to this client');
        }
        filter.clientId = cid;
      } else {
        filter.$or = [
          { clientId: { $in: allowedIds } },
          { clientId: { $exists: false }, assignedEmployeeId: req.auth!.userId },
          { clientId: null, assignedEmployeeId: req.auth!.userId },
        ];
      }
    } else if (clientIdQ && mongoose.isValidObjectId(clientIdQ)) {
      filter.clientId = new mongoose.Types.ObjectId(clientIdQ);
    }

    const events = await CalendarEvent.find(filter).sort({ dueDate: 1 }).lean();
    res.json({
      events: events.map((e) => ({
        id: String(e._id),
        clientId: e.clientId ? String(e.clientId) : undefined,
        title: e.title,
        description: e.description,
        category: e.category,
        dueDate: e.dueDate,
        priority: e.priority,
        status: e.status,
        assignedEmployeeId: e.assignedEmployeeId ? String(e.assignedEmployeeId) : undefined,
        recurrence: e.recurrence,
        deadlineVerifiedByCa: e.deadlineVerifiedByCa,
        verificationNotice: e.verificationNotice,
        linkedReminderId: e.linkedReminderId ? String(e.linkedReminderId) : undefined,
      })),
    });
  } catch (err) {
    next(err);
  }
});

calendarRouter.post(
  '/events',
  requirePermission('reminders.create'),
  validate({ body: createEventSchema }),
  async (req, res, next) => {
    try {
      if (req.body.clientId) {
        await verifyClientAccessForId(req, req.body.clientId);
      }

      if (req.body.assignedEmployeeId) {
        const validMember = await Membership.exists({
          office_id: req.auth!.officeId,
          userId: new mongoose.Types.ObjectId(req.body.assignedEmployeeId),
          status: 'ACTIVE',
        });
        if (!validMember) throw new NotFoundError('Assigned employee not found in this office');
      }

      // Only CA_OWNER can mark a deadline as CA-verified or configure statutory recurrence
      const verifiedByCa = req.auth!.role === 'CA_OWNER' && Boolean(req.body.deadlineVerifiedByCa);
      const dueDate = new Date(req.body.dueDate);

      let linkedReminderId: mongoose.Types.ObjectId | undefined;
      if (req.body.createReminder) {
        const office = await Office.findById(req.auth!.officeId).select('timezone').lean();
        const catMap: Record<string, 'GST_DEADLINE' | 'ITR_DEADLINE' | 'PAYMENT_REMINDER' | 'AUDIT_TASK' | 'CUSTOM'> = {
          GST: 'GST_DEADLINE',
          ITR: 'ITR_DEADLINE',
          PAYMENT: 'PAYMENT_REMINDER',
          AUDIT: 'AUDIT_TASK',
          TAX: 'CUSTOM',
          CUSTOM: 'CUSTOM',
        };
        const reminder = await Reminder.create({
          office_id: req.auth!.officeId,
          clientId: req.body.clientId ? new mongoose.Types.ObjectId(req.body.clientId) : undefined,
          targetEmployeeId: req.body.assignedEmployeeId
            ? new mongoose.Types.ObjectId(req.body.assignedEmployeeId)
            : undefined,
          recipientScope: req.body.clientId && req.body.assignedEmployeeId
            ? 'BOTH'
            : req.body.clientId
              ? 'CLIENT'
              : 'EMPLOYEE',
          category: catMap[req.body.category] || 'CUSTOM',
          title: `Compliance Deadline: ${req.body.title.trim()}`,
          message: req.body.description || `Upcoming compliance deadline on ${dueDate.toISOString().slice(0, 10)}.`,
          channels: req.body.reminderChannels,
          recurrence: req.body.recurrence === 'MONTHLY' ? 'MONTHLY' : req.body.recurrence === 'QUARTERLY' ? 'CUSTOM_DAYS' : 'NONE',
          customIntervalDays: req.body.recurrence === 'QUARTERLY' ? 90 : undefined,
          timezone: office?.timezone || 'Asia/Kolkata',
          nextRunAt: dueDate,
          createdByUserId: req.auth!.userId,
        });
        linkedReminderId = reminder._id as mongoose.Types.ObjectId;
      }

      const event = await CalendarEvent.create({
        office_id: req.auth!.officeId,
        clientId: req.body.clientId ? new mongoose.Types.ObjectId(req.body.clientId) : undefined,
        title: req.body.title.trim(),
        description: req.body.description,
        category: req.body.category,
        dueDate,
        priority: req.body.priority,
        assignedEmployeeId: req.body.assignedEmployeeId
          ? new mongoose.Types.ObjectId(req.body.assignedEmployeeId)
          : undefined,
        recurrence: req.auth!.role === 'CA_OWNER' ? req.body.recurrence : 'NONE',
        deadlineVerifiedByCa: verifiedByCa,
        verificationNotice: verifiedByCa
          ? 'Deadline verified by CA Owner.'
          : 'Deadline not yet verified by CA against current statutory notifications.',
        verifiedByCaUserId: verifiedByCa ? req.auth!.userId : undefined,
        verifiedAt: verifiedByCa ? new Date() : undefined,
        linkedReminderId,
        createdByUserId: req.auth!.userId,
      });

      await recordAuditLog({
        officeId: req.auth!.officeId,
        actorUserId: req.auth!.userId,
        actorRole: req.auth!.role,
        action: 'CALENDAR_EVENT_CREATED',
        targetType: 'CalendarEvent',
        targetId: String(event._id),
        ipAddress: req.ip,
      });

      res.status(201).json({ event });
    } catch (err) {
      next(err);
    }
  },
);

calendarRouter.patch(
  '/events/:eventId',
  requirePermission('reminders.edit'),
  validate({ params: eventIdParam, body: updateEventSchema }),
  async (req, res, next) => {
    try {
      const event = await CalendarEvent.findOne({
        _id: new mongoose.Types.ObjectId(req.params.eventId),
        office_id: req.auth!.officeId,
      });
      if (!event) throw new NotFoundError('Calendar event not found');
      if (event.clientId) await verifyClientAccessForId(req, String(event.clientId));

      if (req.body.deadlineVerifiedByCa !== undefined || req.body.recurrence !== undefined) {
        if (req.auth!.role !== 'CA_OWNER') {
          throw new ForbiddenError('Only CA Owner can verify deadlines or configure recurrence');
        }
      }

      if (req.body.title !== undefined) event.title = req.body.title.trim();
      if (req.body.description !== undefined) event.description = req.body.description;
      if (req.body.dueDate !== undefined) event.dueDate = new Date(req.body.dueDate);
      if (req.body.priority !== undefined) event.priority = req.body.priority;
      if (req.body.status !== undefined) event.status = req.body.status;
      if (req.body.recurrence !== undefined) event.recurrence = req.body.recurrence;
      if (req.body.deadlineVerifiedByCa !== undefined) {
        event.deadlineVerifiedByCa = req.body.deadlineVerifiedByCa;
        event.verificationNotice = req.body.deadlineVerifiedByCa
          ? 'Deadline verified by CA Owner.'
          : 'Deadline marked unverified by CA Owner.';
        event.verifiedByCaUserId = req.auth!.userId;
        event.verifiedAt = new Date();
      }

      await event.save();
      res.json({ event });
    } catch (err) {
      next(err);
    }
  },
);

calendarRouter.post(
  '/events/:eventId/verify-deadline',
  requireOwner,
  validate({ params: eventIdParam }),
  async (req, res, next) => {
    try {
      const event = await CalendarEvent.findOne({
        _id: new mongoose.Types.ObjectId(req.params.eventId),
        office_id: req.auth!.officeId,
      });
      if (!event) throw new NotFoundError('Calendar event not found');

      event.deadlineVerifiedByCa = true;
      event.verificationNotice = 'Deadline verified by CA Owner.';
      event.verifiedByCaUserId = req.auth!.userId;
      event.verifiedAt = new Date();
      await event.save();

      res.json({ event });
    } catch (err) {
      next(err);
    }
  },
);
