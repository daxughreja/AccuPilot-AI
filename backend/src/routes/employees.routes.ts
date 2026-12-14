import { Router } from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import { ALL_PERMISSIONS, type PermissionKey } from '@accupilot/shared';
import { env } from '../config/env.js';
import {
  authenticate,
  requireOfficeMember,
  requireOwner,
  requirePermission,
} from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import {
  AuditLog,
  AuthToken,
  Client,
  EmployeeAssignment,
  Membership,
  Session,
  User,
} from '../models/index.js';
import { recordAuditLog } from '../services/auditLogService.js';
import { assertSubscriptionAllowsUserAdd } from '../services/subscriptionService.js';
import { generateOpaqueToken, hashPassword, sha256 } from '../utils/crypto.js';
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

const syncAssignmentsSchema = z
  .object({
    clientIds: z.array(
      z.string().refine((v) => mongoose.isValidObjectId(v), 'Invalid clientId'),
    ),
  })
  .strict();

const inviteEmployeeSchema = z
  .object({
    fullName: z.string().min(2).max(120),
    email: z.string().email(),
    phone: z.string().max(30).optional(),
    designation: z.string().max(100).optional(),
    permissions: z.array(permissionEnum).default([]),
    clientIds: z
      .array(z.string().refine((v) => mongoose.isValidObjectId(v), 'Invalid clientId'))
      .default([]),
  })
  .strict();

const updateProfileSchema = z
  .object({
    fullName: z.string().min(2).max(120).optional(),
    phone: z.string().max(30).optional(),
    designation: z.string().max(100).optional(),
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

// Only CA_OWNER can invite, create employees, or modify permissions/assignments
employeesRouter.post('/invite', requireOwner, validate({ body: inviteEmployeeSchema }), async (req, res, next) => {
  try {
    await assertSubscriptionAllowsUserAdd(req.auth!.officeId!);
    const email = req.body.email.trim().toLowerCase();
    const existing = await User.findOne({ email });
    if (existing) {
      throw new ConflictError('A user with this email already exists');
    }

    const clientObjectIds = Array.from(new Set(req.body.clientIds as string[])).map(
      (id) => new mongoose.Types.ObjectId(id),
    );
    if (clientObjectIds.length > 0) {
      const validCount = await Client.countDocuments({
        _id: { $in: clientObjectIds },
        office_id: req.auth!.officeId,
      });
      if (validCount !== clientObjectIds.length) {
        throw new NotFoundError('One or more selected clients were not found in this office');
      }
    }

    const tempHash = await hashPassword(generateOpaqueToken(24));
    const user = await User.create({
      email,
      passwordHash: tempHash,
      fullName: req.body.fullName.trim(),
      phone: req.body.phone,
      userType: 'EMPLOYEE',
      isActive: false,
      emailVerified: false,
      sessionVersion: 1,
    });

    const membership = await Membership.create({
      office_id: req.auth!.officeId,
      userId: user._id,
      role: 'EMPLOYEE',
      permissions: Array.from(new Set(req.body.permissions as PermissionKey[])),
      status: 'INVITED',
      designation: req.body.designation,
      invitedByUserId: req.auth!.userId,
    });

    for (const cid of clientObjectIds) {
      await EmployeeAssignment.create({
        office_id: req.auth!.officeId,
        employeeUserId: user._id,
        clientId: cid,
        assignedByUserId: req.auth!.userId,
        isActive: true,
      });
    }

    const rawInviteToken = generateOpaqueToken(32);
    await AuthToken.create({
      userId: user._id,
      email,
      office_id: req.auth!.officeId,
      type: 'EMPLOYEE_INVITE',
      tokenHash: sha256(rawInviteToken),
      expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
    });

    await recordAuditLog({
      officeId: req.auth!.officeId,
      actorUserId: req.auth!.userId,
      actorRole: req.auth!.role,
      action: 'EMPLOYEE_INVITED',
      targetType: 'User',
      targetId: String(user._id),
      details: {
        permissions: membership.permissions,
        clientIds: clientObjectIds.map(String),
      },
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
        assignedClientIds: clientObjectIds.map(String),
      },
      ...(env.NODE_ENV !== 'production' ? { inviteToken: rawInviteToken } : {}),
    });
  } catch (err) {
    next(err);
  }
});

employeesRouter.post('/', requireOwner, validate({ body: createEmployeeSchema }), async (req, res, next) => {
  try {
    await assertSubscriptionAllowsUserAdd(req.auth!.officeId!);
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

      if (req.body.status === 'ACTIVE' && membership.status === 'DEACTIVATED') {
        await assertSubscriptionAllowsUserAdd(req.auth!.officeId!);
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

employeesRouter.patch(
  '/:employeeId/profile',
  requireOwner,
  validate({ params: employeeIdParam, body: updateProfileSchema }),
  async (req, res, next) => {
    try {
      const employeeObjectId = new mongoose.Types.ObjectId(req.params.employeeId);
      const membership = await Membership.findOne({
        office_id: req.auth!.officeId,
        userId: employeeObjectId,
        role: 'EMPLOYEE',
      });
      if (!membership) {
        throw new NotFoundError('Employee not found in this office');
      }

      const userUpdates: Record<string, unknown> = {};
      if (req.body.fullName !== undefined) userUpdates.fullName = req.body.fullName.trim();
      if (req.body.phone !== undefined) userUpdates.phone = req.body.phone.trim();

      if (Object.keys(userUpdates).length > 0) {
        await User.updateOne({ _id: employeeObjectId }, { $set: userUpdates });
      }
      if (req.body.designation !== undefined) {
        membership.designation = req.body.designation.trim();
        await membership.save();
      }

      const updatedUser = await User.findById(employeeObjectId).select('email fullName phone isActive');

      await recordAuditLog({
        officeId: req.auth!.officeId,
        actorUserId: req.auth!.userId,
        actorRole: req.auth!.role,
        action: 'EMPLOYEE_PROFILE_UPDATED',
        targetType: 'User',
        targetId: req.params.employeeId,
        ipAddress: req.ip,
      });

      res.json({
        employee: {
          id: String(employeeObjectId),
          email: updatedUser?.email,
          fullName: updatedUser?.fullName,
          phone: updatedUser?.phone,
          designation: membership.designation,
          status: membership.status,
          permissions: membership.permissions,
        },
      });
    } catch (err) {
      next(err);
    }
  },
);

employeesRouter.put(
  '/:employeeId/assignments',
  requireOwner,
  validate({ params: employeeIdParam, body: syncAssignmentsSchema }),
  async (req, res, next) => {
    try {
      const employeeUserId = new mongoose.Types.ObjectId(req.params.employeeId);
      const membership = await Membership.findOne({
        office_id: req.auth!.officeId,
        userId: employeeUserId,
        role: 'EMPLOYEE',
      });
      if (!membership) {
        throw new NotFoundError('Employee not found in this office');
      }

      const uniqueIds = Array.from(new Set(req.body.clientIds as string[])).map(
        (id) => new mongoose.Types.ObjectId(id),
      );
      if (uniqueIds.length > 0) {
        const validCount = await Client.countDocuments({
          _id: { $in: uniqueIds },
          office_id: req.auth!.officeId,
        });
        if (validCount !== uniqueIds.length) {
          throw new NotFoundError('One or more clients were not found in this office');
        }
      }

      await EmployeeAssignment.updateMany(
        {
          office_id: req.auth!.officeId,
          employeeUserId,
          clientId: { $nin: uniqueIds },
          isActive: true,
        },
        { $set: { isActive: false } },
      );

      for (const clientId of uniqueIds) {
        await EmployeeAssignment.findOneAndUpdate(
          { office_id: req.auth!.officeId, employeeUserId, clientId },
          { $set: { isActive: true, assignedByUserId: req.auth!.userId } },
          { upsert: true },
        );
      }

      await recordAuditLog({
        officeId: req.auth!.officeId,
        actorUserId: req.auth!.userId,
        actorRole: req.auth!.role,
        action: 'EMPLOYEE_ASSIGNMENTS_SYNCED',
        targetType: 'EmployeeAssignment',
        targetId: String(employeeUserId),
        details: { clientIds: uniqueIds.map(String) },
        ipAddress: req.ip,
      });

      res.json({ assignedClientIds: uniqueIds.map(String) });
    } catch (err) {
      next(err);
    }
  },
);

employeesRouter.get(
  '/:employeeId/activity',
  requirePermission('employees.view'),
  validate({ params: employeeIdParam }),
  async (req, res, next) => {
    try {
      const employeeUserId = new mongoose.Types.ObjectId(req.params.employeeId);
      const membership = await Membership.findOne({
        office_id: req.auth!.officeId,
        userId: employeeUserId,
        role: 'EMPLOYEE',
      });
      if (!membership) {
        throw new NotFoundError('Employee not found in this office');
      }

      const logs = await AuditLog.find({
        office_id: req.auth!.officeId,
        actorUserId: employeeUserId,
      })
        .sort({ createdAt: -1 })
        .limit(50)
        .lean();

      res.json({
        activity: logs.map((l) => ({
          id: String(l._id),
          action: l.action,
          targetType: l.targetType,
          targetId: l.targetId,
          status: l.status,
          details: l.details,
          createdAt: l.createdAt,
        })),
      });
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
