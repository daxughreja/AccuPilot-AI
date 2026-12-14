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
import { EmployeeAssignment, Membership, Task } from '../models/index.js';
import { recordAuditLog } from '../services/auditLogService.js';
import { requireWritableSubscriptionMiddleware } from '../services/subscriptionService.js';
import { ForbiddenError, NotFoundError } from '../utils/errors.js';

export const tasksRouter = Router();

tasksRouter.use(authenticate, requireOfficeMember, requireWritableSubscriptionMiddleware);

const createTaskSchema = z
  .object({
    clientId: z
      .string()
      .refine((v) => mongoose.isValidObjectId(v), 'Invalid clientId')
      .optional(),
    title: z.string().min(2).max(200),
    description: z.string().max(3000).optional(),
    priority: z.enum(['LOW', 'MEDIUM', 'HIGH', 'URGENT']).default('MEDIUM'),
    dueDate: z.string().datetime().optional(),
    assignedToUserId: z
      .string()
      .refine((v) => mongoose.isValidObjectId(v), 'Invalid assignedToUserId')
      .optional(),
    clientVisible: z.boolean().default(false),
  })
  .strict();

const updateTaskSchema = z
  .object({
    title: z.string().min(2).max(200).optional(),
    description: z.string().max(3000).optional(),
    priority: z.enum(['LOW', 'MEDIUM', 'HIGH', 'URGENT']).optional(),
    status: z
      .enum(['PENDING', 'IN_PROGRESS', 'UNDER_REVIEW', 'COMPLETED', 'OVERDUE', 'CANCELLED'])
      .optional(),
    dueDate: z.string().datetime().optional(),
    assignedToUserId: z
      .string()
      .refine((v) => mongoose.isValidObjectId(v), 'Invalid assignedToUserId')
      .nullable()
      .optional(),
    clientVisible: z.boolean().optional(),
  })
  .strict();

const commentSchema = z
  .object({
    body: z.string().min(1).max(1500),
  })
  .strict();

const taskIdParam = z.object({
  taskId: z.string().refine((v) => mongoose.isValidObjectId(v), 'Invalid taskId'),
});

function serializeTask(t: Record<string, unknown>) {
  return {
    id: String(t._id),
    office_id: String(t.office_id),
    clientId: t.clientId ? String(t.clientId) : undefined,
    title: t.title,
    description: t.description,
    priority: t.priority,
    status: t.status,
    dueDate: t.dueDate,
    assignedToUserId: t.assignedToUserId ? String(t.assignedToUserId) : undefined,
    createdByUserId: String(t.createdByUserId),
    clientVisible: t.clientVisible,
    attachments: t.attachments || [],
    comments: t.comments || [],
    history: t.history || [],
    completedAt: t.completedAt,
    createdAt: t.createdAt,
    updatedAt: t.updatedAt,
  };
}

tasksRouter.get('/', async (req, res, next) => {
  try {
    const filter: Record<string, unknown> = { office_id: req.auth!.officeId };
    const clientIdQuery = typeof req.query.clientId === 'string' ? req.query.clientId : undefined;
    const statusQuery = typeof req.query.status === 'string' ? req.query.status : undefined;

    if (statusQuery) filter.status = statusQuery;

    if (req.auth!.role === 'CLIENT') {
      if (!req.auth!.clientId) {
        res.json({ tasks: [] });
        return;
      }
      filter.clientId = req.auth!.clientId;
      filter.clientVisible = true;
    } else if (req.auth!.role === 'EMPLOYEE') {
      if (!req.auth!.permissions.includes('tasks.view')) {
        throw new ForbiddenError('Missing tasks.view permission');
      }
      const assignments = await EmployeeAssignment.find({
        office_id: req.auth!.officeId,
        employeeUserId: req.auth!.userId,
        isActive: true,
      }).select('clientId');
      const allowedIds = assignments.map((a) => a.clientId);

      if (clientIdQuery) {
        if (!mongoose.isValidObjectId(clientIdQuery)) throw new NotFoundError('Client not found');
        const reqClientId = new mongoose.Types.ObjectId(clientIdQuery);
        if (!allowedIds.some((id) => id.equals(reqClientId))) {
          throw new ForbiddenError('You are not assigned to this client');
        }
        filter.clientId = reqClientId;
      } else {
        filter.$or = [
          { clientId: { $in: allowedIds } },
          { clientId: { $exists: false }, assignedToUserId: req.auth!.userId },
          { clientId: null, assignedToUserId: req.auth!.userId },
        ];
      }
    } else if (clientIdQuery && mongoose.isValidObjectId(clientIdQuery)) {
      filter.clientId = new mongoose.Types.ObjectId(clientIdQuery);
    }

    const docs = await Task.find(filter).sort({ dueDate: 1, createdAt: -1 }).lean();
    res.json({ tasks: docs.map((d) => serializeTask(d as unknown as Record<string, unknown>)) });
  } catch (err) {
    next(err);
  }
});

tasksRouter.get('/workload', requirePermission('tasks.view'), async (req, res, next) => {
  try {
    const agg = await Task.aggregate([
      { $match: { office_id: req.auth!.officeId } },
      {
        $group: {
          _id: { assignedToUserId: '$assignedToUserId', status: '$status' },
          count: { $sum: 1 },
        },
      },
    ]);
    res.json({ workload: agg });
  } catch (err) {
    next(err);
  }
});

tasksRouter.post(
  '/',
  requirePermission('tasks.create'),
  validate({ body: createTaskSchema }),
  async (req, res, next) => {
    try {
      if (req.body.clientId) {
        await verifyClientAccessForId(req, req.body.clientId);
      }

      if (req.body.assignedToUserId) {
        if (req.auth!.role === 'EMPLOYEE' && !req.auth!.permissions.includes('tasks.assign')) {
          throw new ForbiddenError('Missing tasks.assign permission');
        }
        const memberExists = await Membership.exists({
          office_id: req.auth!.officeId,
          userId: new mongoose.Types.ObjectId(req.body.assignedToUserId),
          role: { $in: ['CA_OWNER', 'EMPLOYEE'] },
          status: 'ACTIVE',
        });
        if (!memberExists) {
          throw new NotFoundError('Assignee is not an active member of this office');
        }
      }

      const task = await Task.create({
        office_id: req.auth!.officeId,
        clientId: req.body.clientId ? new mongoose.Types.ObjectId(req.body.clientId) : undefined,
        title: req.body.title.trim(),
        description: req.body.description,
        priority: req.body.priority,
        dueDate: req.body.dueDate ? new Date(req.body.dueDate) : undefined,
        assignedToUserId: req.body.assignedToUserId
          ? new mongoose.Types.ObjectId(req.body.assignedToUserId)
          : undefined,
        createdByUserId: req.auth!.userId,
        clientVisible: req.body.clientVisible,
        history: [
          {
            action: 'TASK_CREATED',
            actorUserId: req.auth!.userId,
            actorRole: req.auth!.role!,
            timestamp: new Date(),
          },
        ],
      });

      await recordAuditLog({
        officeId: req.auth!.officeId,
        actorUserId: req.auth!.userId,
        actorRole: req.auth!.role,
        action: 'TASK_CREATED',
        targetType: 'Task',
        targetId: String(task._id),
        ipAddress: req.ip,
      });

      res.status(201).json({ task: serializeTask(task.toObject() as unknown as Record<string, unknown>) });
    } catch (err) {
      next(err);
    }
  },
);

tasksRouter.patch(
  '/:taskId',
  requirePermission('tasks.update'),
  validate({ params: taskIdParam, body: updateTaskSchema }),
  async (req, res, next) => {
    try {
      const task = await Task.findOne({
        _id: new mongoose.Types.ObjectId(req.params.taskId),
        office_id: req.auth!.officeId,
      });
      if (!task) throw new NotFoundError('Task not found');

      if (task.clientId) {
        await verifyClientAccessForId(req, String(task.clientId));
      }

      if (req.body.assignedToUserId !== undefined) {
        if (req.auth!.role === 'EMPLOYEE' && !req.auth!.permissions.includes('tasks.assign')) {
          throw new ForbiddenError('Missing tasks.assign permission');
        }
        if (req.body.assignedToUserId === null) {
          task.assignedToUserId = undefined;
        } else {
          const memberExists = await Membership.exists({
            office_id: req.auth!.officeId,
            userId: new mongoose.Types.ObjectId(req.body.assignedToUserId),
            role: { $in: ['CA_OWNER', 'EMPLOYEE'] },
            status: 'ACTIVE',
          });
          if (!memberExists) {
            throw new NotFoundError('Assignee is not an active member of this office');
          }
          task.assignedToUserId = new mongoose.Types.ObjectId(req.body.assignedToUserId);
        }
      }

      if (req.body.title !== undefined) task.title = req.body.title.trim();
      if (req.body.description !== undefined) task.description = req.body.description;
      if (req.body.priority !== undefined) task.priority = req.body.priority;
      if (req.body.clientVisible !== undefined) task.clientVisible = req.body.clientVisible;
      if (req.body.dueDate !== undefined) task.dueDate = new Date(req.body.dueDate);
      if (req.body.status !== undefined) {
        task.status = req.body.status;
        if (req.body.status === 'COMPLETED') {
          task.completedAt = new Date();
        }
      }

      task.history.push({
        action: 'TASK_UPDATED',
        actorUserId: req.auth!.userId,
        actorRole: req.auth!.role!,
        timestamp: new Date(),
        details: req.body.status ? `Status -> ${req.body.status}` : undefined,
      });

      await task.save();

      res.json({ task: serializeTask(task.toObject() as unknown as Record<string, unknown>) });
    } catch (err) {
      next(err);
    }
  },
);

tasksRouter.post(
  '/:taskId/comments',
  requirePermission('tasks.update'),
  validate({ params: taskIdParam, body: commentSchema }),
  async (req, res, next) => {
    try {
      const task = await Task.findOne({
        _id: new mongoose.Types.ObjectId(req.params.taskId),
        office_id: req.auth!.officeId,
      });
      if (!task) throw new NotFoundError('Task not found');

      if (task.clientId) {
        await verifyClientAccessForId(req, String(task.clientId));
      }

      task.comments.push({
        authorUserId: req.auth!.userId,
        authorRole: req.auth!.role!,
        body: req.body.body,
        createdAt: new Date(),
      });
      await task.save();

      res.status(201).json({ task: serializeTask(task.toObject() as unknown as Record<string, unknown>) });
    } catch (err) {
      next(err);
    }
  },
);
