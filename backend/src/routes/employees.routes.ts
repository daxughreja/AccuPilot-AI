import { Router } from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import { ALL_PERMISSIONS, type PermissionKey } from '@accupilot/shared';
import {
  authenticate,
  requireOfficeMember,
  requireOwner,
  requirePermission,
} from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import {
  Client,
  EmployeeAssignment,
  Membership,
  Session,
  User,
} from '../models/index.js';
import { recordAuditLog } from '../services/auditLogService.js';
import { hashPassword } from '../utils/crypto.js';
import { ConflictError, ForbiddenError, NotFoundError } from '../utils/errors.js';

export const employeesRouter = Router();

employeesRouter.use(authenticate, requireOfficeMember);

const permissionEnum = z.enum(ALL_PERMISSIONS);

const createEmployeeSchema = z
  .object({
    fullName: z.string().min(2).max(120),
    email: z.string().email(),
    password: z.string().min(8).max(128),
    phone: z.string().max(30).optional(),
    designation: z.string().max(100).optional(),
    permissions: z.array(permissionEnum).default([]),
  })
  .strict();

const updatePermissionsSchema = z
  .object({
    permissions: z.array(permissionEnum),
  })
  .strict();

const updateStatusSchema = z
  .object({
    status: z.enum(['ACTIVE', 'DEACTIVATED']),
  })
  .strict();

const assignClientSchema = z
  .object({
    clientId: z.string().refine((v) => mongoose.isValidObjectId(v), 'Invalid clientId'),
  })
  .strict();

const employeeIdParam = z.object({
  employeeId: z.string().refine((v) => mongoose.isValidObjectId(v), 'Invalid employeeId'),
});

const assignmentParam = z.object({
  employeeId: z.string().refine((v) => mongoose.isValidObjectId(v), 'Invalid employeeId'),
  clientId: z.string().refine((v) => mongoose.isValidObjectId(v), 'Invalid clientId'),
});

employeesRouter.get('/', requirePermission('employees.view'), async (req, res, next) => {
  try {
    const memberships = await Membership.find({
      office_id: req.auth!.officeId,
      role: 'EMPLOYEE',
    }).populate('userId', 'email fullName phone isActive lastLoginAt');

    const assignments = await EmployeeAssignment.find({
      office_id: req.auth!.officeId,
      isActive: true,
    });

    const assignmentMap = new Map<string, string[]>();
    for (const a of assignments) {
      const key = String(a.employeeUserId);
      const list = assignmentMap.get(key) || [];
      list.push(String(a.clientId));
      assignmentMap.set(key, list);
    }

    const employees = memberships.map((m) => {
      const u = m.userId as unknown as {
        _id: mongoose.Types.ObjectId;
        email: string;
        fullName: string;
        phone?: string;
        isActive: boolean;
        lastLoginAt?: Date;
      };
      return {
        id: String(u._id),
        membershipId: String(m._id),
        email: u.email,
        fullName: u.fullName,
        phone: u.phone,
        designation: m.designation,
        status: m.status,
        isActive: u.isActive,
        permissions: m.permissions,
        assignedClientIds: assignmentMap.get(String(u._id)) || [],
        lastLoginAt: u.lastLoginAt,
      };
    });

    res.json({ employees });
  } catch (err) {
    next(err);
  }
});

// Only CA_OWNER can create employees or modify permissions/assignments
employeesRouter.post('/', requireOwner, validate({ body: createEmployeeSchema }), async (req, res, next) => {
  try {
    const email = req.body.email.trim().toLowerCase();
    const existing = await User.findOne({ email });
    if (existing) {
      throw new ConflictError('A user with this email already exists');
    }

    const passwordHash = await hashPassword(req.body.password);
    const user = await User.create({
      email,
      passwordHash,
      fullName: req.body.fullName.trim(),
      phone: req.body.phone,
      userType: 'EMPLOYEE',
      isActive: true,
      emailVerified: true,
      sessionVersion: 1,
    });

    const membership = await Membership.create({
      office_id: req.auth!.officeId,
      userId: user._id,
      role: 'EMPLOYEE',
      permissions: Array.from(new Set(req.body.permissions as PermissionKey[])),
      status: 'ACTIVE',
      designation: req.body.designation,
      invitedByUserId: req.auth!.userId,
    });

    await recordAuditLog({
      officeId: req.auth!.officeId,
      actorUserId: req.auth!.userId,
      actorRole: req.auth!.role,
      action: 'EMPLOYEE_CREATED',
      targetType: 'User',
      targetId: String(user._id),
      details: { permissions: membership.permissions },
      ipAddress: req.ip,
    });

    res.status(201).json({
      employee: {
        id: String(user._id),
        email: user.email,
        fullName: user.fullName,
        designation: membership.designation,
        status: membership.status,
        permissions: membership.permissions,
      },
    });
  } catch (err) {
    next(err);
  }
});

employeesRouter.patch(
  '/:employeeId/permissions',
  requireOwner,
  validate({ params: employeeIdParam, body: updatePermissionsSchema }),
  async (req, res, next) => {
    try {
      const membership = await Membership.findOne({
        office_id: req.auth!.officeId,
        userId: new mongoose.Types.ObjectId(req.params.employeeId),
        role: 'EMPLOYEE',
      });
      if (!membership) {
        throw new NotFoundError('Employee not found in this office');
      }

      membership.permissions = Array.from(new Set(req.body.permissions as PermissionKey[]));
      await membership.save();

      await recordAuditLog({
        officeId: req.auth!.officeId,
        actorUserId: req.auth!.userId,
        actorRole: req.auth!.role,
        action: 'EMPLOYEE_PERMISSIONS_UPDATED',
        targetType: 'Membership',
        targetId: String(membership._id),
        details: { employeeUserId: req.params.employeeId, permissions: membership.permissions },
        ipAddress: req.ip,
      });

      res.json({ permissions: membership.permissions });
    } catch (err) {
      next(err);
    }
  },
);

employeesRouter.patch(
  '/:employeeId/status',
  requireOwner,
  validate({ params: employeeIdParam, body: updateStatusSchema }),
  async (req, res, next) => {
    try {
      const employeeObjectId = new mongoose.Types.ObjectId(req.params.employeeId);
      if (employeeObjectId.equals(req.auth!.userId)) {
        throw new ForbiddenError('Owner cannot deactivate themselves here');
      }

      const membership = await Membership.findOne({
        office_id: req.auth!.officeId,
        userId: employeeObjectId,
        role: 'EMPLOYEE',
      });
      if (!membership) {
        throw new NotFoundError('Employee not found in this office');
      }

      membership.status = req.body.status;
      await membership.save();

      const isActive = req.body.status === 'ACTIVE';
      await User.updateOne(
        { _id: employeeObjectId },
        { $set: { isActive }, $inc: { sessionVersion: 1 } },
      );

      if (!isActive) {
        await Session.updateMany(
          { userId: employeeObjectId, revokedAt: { $exists: false } },
          { $set: { revokedAt: new Date() } },
        );
      }

      await recordAuditLog({
        officeId: req.auth!.officeId,
        actorUserId: req.auth!.userId,
        actorRole: req.auth!.role,
        action: isActive ? 'EMPLOYEE_ACTIVATED' : 'EMPLOYEE_DEACTIVATED',
        targetType: 'User',
        targetId: req.params.employeeId,
        ipAddress: req.ip,
      });

      res.json({ status: membership.status, isActive });
    } catch (err) {
      next(err);
    }
  },
);

employeesRouter.post(
  '/:employeeId/assignments',
  requireOwner,
  validate({ params: employeeIdParam, body: assignClientSchema }),
  async (req, res, next) => {
    try {
      const employeeUserId = new mongoose.Types.ObjectId(req.params.employeeId);
      const clientId = new mongoose.Types.ObjectId(req.body.clientId);

      const [membership, client] = await Promise.all([
        Membership.findOne({ office_id: req.auth!.officeId, userId: employeeUserId, role: 'EMPLOYEE' }),
        Client.findOne({ _id: clientId, office_id: req.auth!.officeId }),
      ]);

      if (!membership) throw new NotFoundError('Employee not found in this office');
      if (!client) throw new NotFoundError('Client not found in this office');

      const assignment = await EmployeeAssignment.findOneAndUpdate(
        { office_id: req.auth!.officeId, employeeUserId, clientId },
        {
          $set: {
            isActive: true,
            assignedByUserId: req.auth!.userId,
          },
        },
        { upsert: true, new: true },
      );

      await recordAuditLog({
        officeId: req.auth!.officeId,
        actorUserId: req.auth!.userId,
        actorRole: req.auth!.role,
        action: 'CLIENT_ASSIGNED',
        targetType: 'EmployeeAssignment',
        targetId: String(assignment._id),
        details: { employeeUserId: String(employeeUserId), clientId: String(clientId) },
        ipAddress: req.ip,
      });

      res.status(201).json({ assignment });
    } catch (err) {
      next(err);
    }
  },
);

employeesRouter.delete(
  '/:employeeId/assignments/:clientId',
  requireOwner,
  validate({ params: assignmentParam }),
  async (req, res, next) => {
    try {
      const result = await EmployeeAssignment.findOneAndUpdate(
        {
          office_id: req.auth!.officeId,
          employeeUserId: new mongoose.Types.ObjectId(req.params.employeeId),
          clientId: new mongoose.Types.ObjectId(req.params.clientId),
          isActive: true,
        },
        { $set: { isActive: false } },
        { new: true },
      );

      if (!result) {
        throw new NotFoundError('Active assignment not found');
      }

      await recordAuditLog({
        officeId: req.auth!.officeId,
        actorUserId: req.auth!.userId,
        actorRole: req.auth!.role,
        action: 'CLIENT_ASSIGNMENT_REVOKED',
        targetType: 'EmployeeAssignment',
        targetId: String(result._id),
        details: {
          employeeUserId: req.params.employeeId,
          clientId: req.params.clientId,
        },
        ipAddress: req.ip,
      });

      res.json({ message: 'Client assignment revoked' });
    } catch (err) {
      next(err);
    }
  },
);
