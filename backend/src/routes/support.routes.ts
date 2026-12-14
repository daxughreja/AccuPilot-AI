import { Router } from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import { authenticate, requireOfficeMember, requireOwner } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import { Client, SupportRequest, User } from '../models/index.js';
import { recordAuditLog } from '../services/auditLogService.js';
import { AppError, NotFoundError } from '../utils/errors.js';

export const supportRouter = Router();

supportRouter.use(authenticate, requireOfficeMember, requireOwner);

const requestIdParam = z.object({
  requestId: z.string().refine((v) => mongoose.isValidObjectId(v), 'Invalid requestId'),
});

const createOfficeSupportSchema = z
  .object({
    subject: z.string().min(3).max(180),
    description: z.string().min(5).max(3000),
    requestedScope: z.enum(['NONE', 'METADATA_ONLY', 'SPECIFIC_CLIENT']).default('METADATA_ONLY'),
    requestedDurationMinutes: z.number().int().min(5).max(1440).default(60),
    requestedClientId: z
      .string()
      .refine((v) => mongoose.isValidObjectId(v), 'Invalid requestedClientId')
      .optional(),
  })
  .strict();

const approveSupportSchema = z
  .object({
    scope: z.enum(['METADATA_ONLY', 'SPECIFIC_CLIENT']),
    durationMinutes: z.number().int().min(5).max(1440).default(60),
    targetClientId: z
      .string()
      .refine((v) => mongoose.isValidObjectId(v), 'Invalid targetClientId')
      .optional(),
    grantedToAdminId: z
      .string()
      .refine((v) => mongoose.isValidObjectId(v), 'Invalid grantedToAdminId')
      .optional(),
  })
  .strict();

supportRouter.get('/', async (req, res, next) => {
  try {
    const items = await SupportRequest.find({ office_id: req.auth!.officeId })
      .sort({ createdAt: -1 })
      .limit(100)
      .lean();
    const now = new Date();
    res.json({
      items: items.map((r) => ({
        id: String(r._id),
        initiatedBy: r.initiatedBy ?? 'OFFICE',
        subject: r.subject,
        description: r.description,
        reason: r.reason ?? null,
        requestedScope: r.requestedScope ?? 'METADATA_ONLY',
        requestedDurationMinutes: r.requestedDurationMinutes ?? 60,
        requestedClientId: r.requestedClientId ? String(r.requestedClientId) : null,
        status: r.status,
        isGrantActive:
          r.status === 'ACCESS_GRANTED' &&
          !r.accessGrant?.revokedAt &&
          Boolean(r.accessGrant?.expiresAt && r.accessGrant.expiresAt > now) &&
          r.accessGrant?.scope !== 'NONE',
        accessGrant: r.accessGrant
          ? {
              scope: r.accessGrant.scope,
              targetClientId: r.accessGrant.targetClientId
                ? String(r.accessGrant.targetClientId)
                : null,
              grantedAt: r.accessGrant.grantedAt ?? null,
              expiresAt: r.accessGrant.expiresAt ?? null,
              revokedAt: r.accessGrant.revokedAt ?? null,
            }
          : null,
        accessLogsCount: r.accessLogsCount ?? 0,
        createdAt: r.createdAt,
      })),
    });
  } catch (err) {
    next(err);
  }
});

supportRouter.post(
  '/',
  validate({ body: createOfficeSupportSchema }),
  async (req, res, next) => {
    try {
      if (req.body.requestedScope === 'SPECIFIC_CLIENT') {
        if (!req.body.requestedClientId) {
          throw new AppError(
            'requestedClientId is required for SPECIFIC_CLIENT support requests',
            400,
            'CLIENT_ID_REQUIRED',
          );
        }
        const clientExists = await Client.exists({
          _id: new mongoose.Types.ObjectId(req.body.requestedClientId),
          office_id: req.auth!.officeId,
        });
        if (!clientExists) {
          throw new NotFoundError('Specified client not found in this office');
        }
      }

      const item = await SupportRequest.create({
        office_id: req.auth!.officeId,
        requestedByUserId: req.auth!.userId,
        initiatedBy: 'OFFICE',
        subject: req.body.subject.trim(),
        description: req.body.description.trim(),
        requestedScope: req.body.requestedScope,
        requestedDurationMinutes: req.body.requestedDurationMinutes,
        requestedClientId: req.body.requestedClientId
          ? new mongoose.Types.ObjectId(req.body.requestedClientId)
          : undefined,
        status: 'OPEN',
      });

      await recordAuditLog({
        officeId: req.auth!.officeId,
        actorUserId: req.auth!.userId,
        actorRole: req.auth!.role,
        action: 'OFFICE_SUPPORT_REQUEST_CREATED',
        targetType: 'SupportRequest',
        targetId: String(item._id),
        ipAddress: req.ip,
      });

      res.status(201).json({
        supportRequest: {
          id: String(item._id),
          initiatedBy: item.initiatedBy,
          subject: item.subject,
          status: item.status,
          requestedScope: item.requestedScope,
          requestedDurationMinutes: item.requestedDurationMinutes,
          createdAt: item.createdAt,
        },
      });
    } catch (err) {
      next(err);
    }
  },
);

supportRouter.post(
  '/:requestId/approve',
  validate({ params: requestIdParam, body: approveSupportSchema }),
  async (req, res, next) => {
    try {
      const supportReq = await SupportRequest.findOne({
        _id: new mongoose.Types.ObjectId(req.params.requestId),
        office_id: req.auth!.officeId,
      });
      if (!supportReq) {
        throw new NotFoundError('Support request not found in this office');
      }
      if (supportReq.status !== 'OPEN') {
        throw new AppError(
          `Cannot approve support request in status ${supportReq.status}`,
          400,
          'INVALID_SUPPORT_STATE',
        );
      }

      let adminUserId: mongoose.Types.ObjectId | undefined;
      if (req.body.grantedToAdminId) {
        const admin = await User.findOne({
          _id: new mongoose.Types.ObjectId(req.body.grantedToAdminId),
          userType: 'SUPER_ADMIN',
          isActive: true,
        })
          .select('_id')
          .lean();
        if (!admin) {
          throw new NotFoundError('Specified active Super Admin user not found');
        }
        adminUserId = admin._id as mongoose.Types.ObjectId;
      } else if (supportReq.initiatedBy === 'SUPER_ADMIN') {
        adminUserId = supportReq.requestedByUserId;
      } else {
        const firstAdmin = await User.findOne({ userType: 'SUPER_ADMIN', isActive: true })
          .select('_id')
          .lean();
        if (!firstAdmin) {
          throw new NotFoundError('No active Super Admin account available to bind grant');
        }
        adminUserId = firstAdmin._id as mongoose.Types.ObjectId;
      }

      let targetClientObjId: mongoose.Types.ObjectId | undefined;
      if (req.body.scope === 'SPECIFIC_CLIENT') {
        const rawCid = req.body.targetClientId ?? (supportReq.requestedClientId ? String(supportReq.requestedClientId) : undefined);
        if (!rawCid) {
          throw new AppError(
            'targetClientId is required for SPECIFIC_CLIENT support approval',
            400,
            'CLIENT_ID_REQUIRED',
          );
        }
        const exists = await Client.exists({
          _id: new mongoose.Types.ObjectId(rawCid),
          office_id: req.auth!.officeId,
        });
        if (!exists) {
          throw new NotFoundError('Target client not found in this office');
        }
        targetClientObjId = new mongoose.Types.ObjectId(rawCid);
      }

      const now = new Date();
      const expiresAt = new Date(now.getTime() + req.body.durationMinutes * 60 * 1000);

      supportReq.status = 'ACCESS_GRANTED';
      supportReq.accessGrant = {
        grantedToAdminId: adminUserId,
        approvedByOwnerId: req.auth!.userId,
        scope: req.body.scope,
        targetClientId: targetClientObjId,
        grantedAt: now,
        expiresAt,
      };
      await supportReq.save();

      await recordAuditLog({
        officeId: req.auth!.officeId,
        actorUserId: req.auth!.userId,
        actorRole: req.auth!.role,
        action: 'SUPPORT_ACCESS_APPROVED',
        targetType: 'SupportRequest',
        targetId: String(supportReq._id),
        details: {
          scope: req.body.scope,
          durationMinutes: req.body.durationMinutes,
          expiresAt: expiresAt.toISOString(),
          targetClientId: targetClientObjId ? String(targetClientObjId) : null,
        },
        ipAddress: req.ip,
      });

      res.json({
        supportRequest: {
          id: String(supportReq._id),
          status: supportReq.status,
          accessGrant: {
            scope: supportReq.accessGrant.scope,
            targetClientId: targetClientObjId ? String(targetClientObjId) : null,
            grantedAt: supportReq.accessGrant.grantedAt,
            expiresAt: supportReq.accessGrant.expiresAt,
          },
        },
      });
    } catch (err) {
      next(err);
    }
  },
);

supportRouter.post(
  '/:requestId/deny',
  validate({ params: requestIdParam }),
  async (req, res, next) => {
    try {
      const supportReq = await SupportRequest.findOne({
        _id: new mongoose.Types.ObjectId(req.params.requestId),
        office_id: req.auth!.officeId,
      });
      if (!supportReq) {
        throw new NotFoundError('Support request not found in this office');
      }
      if (supportReq.status !== 'OPEN') {
        throw new AppError(
          `Cannot deny support request in status ${supportReq.status}`,
          400,
          'INVALID_SUPPORT_STATE',
        );
      }

      supportReq.status = 'DENIED';
      supportReq.deniedAt = new Date();
      supportReq.deniedByUserId = req.auth!.userId;
      await supportReq.save();

      await recordAuditLog({
        officeId: req.auth!.officeId,
        actorUserId: req.auth!.userId,
        actorRole: req.auth!.role,
        action: 'SUPPORT_ACCESS_DENIED_BY_OWNER',
        targetType: 'SupportRequest',
        targetId: String(supportReq._id),
        ipAddress: req.ip,
      });

      res.json({ id: String(supportReq._id), status: supportReq.status });
    } catch (err) {
      next(err);
    }
  },
);

supportRouter.post(
  '/:requestId/revoke',
  validate({ params: requestIdParam }),
  async (req, res, next) => {
    try {
      const supportReq = await SupportRequest.findOne({
        _id: new mongoose.Types.ObjectId(req.params.requestId),
        office_id: req.auth!.officeId,
      });
      if (!supportReq) {
        throw new NotFoundError('Support request not found in this office');
      }
      if (supportReq.status !== 'ACCESS_GRANTED' || !supportReq.accessGrant) {
        throw new AppError('No active support access grant to revoke', 400, 'NOT_GRANTED');
      }

      supportReq.status = 'CLOSED';
      supportReq.accessGrant.revokedAt = new Date();
      supportReq.accessGrant.revokedByUserId = req.auth!.userId;
      await supportReq.save();

      await recordAuditLog({
        officeId: req.auth!.officeId,
        actorUserId: req.auth!.userId,
        actorRole: req.auth!.role,
        action: 'SUPPORT_ACCESS_REVOKED',
        targetType: 'SupportRequest',
        targetId: String(supportReq._id),
        ipAddress: req.ip,
      });

      res.json({
        id: String(supportReq._id),
        status: supportReq.status,
        revokedAt: supportReq.accessGrant.revokedAt,
      });
    } catch (err) {
      next(err);
    }
  },
);
