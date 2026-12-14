import { Router } from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import { env } from '../config/env.js';
import { authenticate, requireSuperAdmin } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import {
  AuditLog,
  Client,
  DocumentRecord,
  Membership,
  Notification,
  Office,
  PLAN_DEFAULT_LIMITS,
  Subscription,
  SupportRequest,
  Task,
  User,
} from '../models/index.js';
import { recordAuditLog } from '../services/auditLogService.js';
import { fetchDocumentServiceCapabilities } from '../services/documentProcessingService.js';
import { getEffectiveSubscriptionState } from '../services/subscriptionService.js';
import { AppError, ForbiddenError, NotFoundError } from '../utils/errors.js';

export const superAdminRouter = Router();

superAdminRouter.use(authenticate, requireSuperAdmin);

const officeIdParam = z.object({
  officeId: z.string().refine((v) => mongoose.isValidObjectId(v), 'Invalid officeId'),
});

const requestIdParam = z.object({
  requestId: z.string().refine((v) => mongoose.isValidObjectId(v), 'Invalid requestId'),
});

const updateOfficeStatusSchema = z
  .object({
    status: z.enum(['ACTIVE', 'SUSPENDED', 'DEACTIVATED']),
    reason: z.string().min(3).max(500).optional(),
  })
  .strict();

const updateSubscriptionSchema = z
  .object({
    plan: z.enum(['FREE', 'BASIC', 'PROFESSIONAL', 'ENTERPRISE']).optional(),
    status: z.enum(['TRIAL', 'ACTIVE', 'PAST_DUE', 'SUSPENDED', 'CANCELLED']).optional(),
    applyPlanDefaults: z.boolean().optional(),
    limits: z
      .object({
        maxUsers: z.number().int().min(1).max(10000).optional(),
        maxClients: z.number().int().min(1).max(50000).optional(),
        maxStorageMb: z.number().int().min(10).max(5000000).optional(),
        maxAiJobsPerMonth: z.number().int().min(0).max(1000000).optional(),
        aiAuditEnabled: z.boolean().optional(),
      })
      .strict()
      .optional(),
    trialEndsAt: z.string().datetime().nullable().optional(),
    currentPeriodEndsAt: z.string().datetime().nullable().optional(),
    gracePeriodEndsAt: z.string().datetime().nullable().optional(),
    reason: z.string().max(500).optional(),
  })
  .strict();

const createSupportAccessRequestSchema = z
  .object({
    officeId: z.string().refine((v) => mongoose.isValidObjectId(v), 'Invalid officeId'),
    subject: z.string().min(3).max(180),
    description: z.string().min(5).max(3000),
    reason: z.string().min(3).max(1000),
    requestedScope: z.enum(['METADATA_ONLY', 'SPECIFIC_CLIENT']).default('METADATA_ONLY'),
    requestedDurationMinutes: z.number().int().min(5).max(1440).default(60),
    requestedClientId: z
      .string()
      .refine((v) => mongoose.isValidObjectId(v), 'Invalid requestedClientId')
      .optional(),
  })
  .strict();

superAdminRouter.get('/dashboard', async (_req, res, next) => {
  try {
    const now = new Date();
    const [
      totalOffices,
      activeOffices,
      suspendedOffices,
      deactivatedOffices,
      totalUsers,
      activeUsers,
      subscriptions,
      storageByOffice,
      openSupportRequests,
      activeAccessGrants,
      recentLogs,
      docServiceCaps,
    ] = await Promise.all([
      Office.countDocuments({}),
      Office.countDocuments({ status: 'ACTIVE' }),
      Office.countDocuments({ status: 'SUSPENDED' }),
      Office.countDocuments({ status: 'DEACTIVATED' }),
      User.countDocuments({}),
      User.countDocuments({ isActive: true }),
      Subscription.find({}).select('office_id plan status trialEndsAt currentPeriodEndsAt').lean(),
      DocumentRecord.aggregate<{ _id: mongoose.Types.ObjectId; totalBytes: number; count: number }>([
        { $match: { status: { $ne: 'DELETED' } } },
        {
          $group: {
            _id: '$office_id',
            totalBytes: { $sum: '$sizeBytes' },
            count: { $sum: 1 },
          },
        },
      ]),
      SupportRequest.countDocuments({ status: 'OPEN' }),
      SupportRequest.countDocuments({
        status: 'ACCESS_GRANTED',
        'accessGrant.revokedAt': { $exists: false },
        'accessGrant.expiresAt': { $gt: now },
      }),
      AuditLog.find({})
        .sort({ createdAt: -1 })
        .limit(25)
        .select('office_id actorRole action targetType targetId status createdAt')
        .lean(),
      fetchDocumentServiceCapabilities(),
    ]);

    const planCounts: Record<string, number> = {
      FREE: 0,
      BASIC: 0,
      PROFESSIONAL: 0,
      ENTERPRISE: 0,
    };
    const statusCounts: Record<string, number> = {
      TRIAL: 0,
      ACTIVE: 0,
      PAST_DUE: 0,
      SUSPENDED: 0,
      CANCELLED: 0,
    };
    for (const sub of subscriptions) {
      planCounts[sub.plan] = (planCounts[sub.plan] ?? 0) + 1;
      statusCounts[sub.status] = (statusCounts[sub.status] ?? 0) + 1;
    }

    const totalStorageBytes = storageByOffice.reduce((sum, item) => sum + item.totalBytes, 0);
    const totalDocumentsCount = storageByOffice.reduce((sum, item) => sum + item.count, 0);

    res.json({
      stats: {
        totalOffices,
        activeOffices,
        suspendedOffices,
        deactivatedOffices,
        totalUsers,
        activeUsers,
        openSupportRequests,
        activeAccessGrants,
        totalDocumentsCount,
        totalStorageMb: Number((totalStorageBytes / (1024 * 1024)).toFixed(2)),
      },
      subscriptions: {
        byPlan: planCounts,
        byStatus: statusCounts,
        paymentAdapterStatus: 'NOT_CONFIGURED_MANUAL_ADMIN',
      },
      health: {
        backendStatus: 'HEALTHY',
        mongoReadyState: mongoose.connection.readyState,
        uptimeSeconds: Math.round(process.uptime()),
        documentServiceAvailable: docServiceCaps.serviceReachable,
        ocrAvailable: Boolean(docServiceCaps.health?.ocr_available),
        aiProvider: env.AI_PROVIDER,
        emailProvider: env.EMAIL_PROVIDER,
      },
      recentActivity: recentLogs.map((log) => ({
        id: String(log._id),
        officeId: log.office_id ? String(log.office_id) : null,
        actorRole: log.actorRole ?? null,
        action: log.action,
        targetType: log.targetType,
        targetId: log.targetId ?? null,
        status: log.status,
        createdAt: log.createdAt,
      })),
    });
  } catch (err) {
    next(err);
  }
});

superAdminRouter.get('/offices', async (req, res, next) => {
  try {
    const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';
    const statusFilter = typeof req.query.status === 'string' ? req.query.status.trim() : '';
    const page = Math.max(1, Number(req.query.page ?? 1) || 1);
    const limit = Math.min(50, Math.max(1, Number(req.query.limit ?? 20) || 20));

    const filter: Record<string, unknown> = {};
    if (statusFilter && ['ACTIVE', 'SUSPENDED', 'DEACTIVATED'].includes(statusFilter)) {
      filter.status = statusFilter;
    }
    if (search) {
      const escaped = search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      filter.$or = [
        { name: new RegExp(escaped, 'i') },
        { caName: new RegExp(escaped, 'i') },
        { email: new RegExp(escaped, 'i') },
      ];
    }

    const [total, offices] = await Promise.all([
      Office.countDocuments(filter),
      Office.find(filter)
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
    ]);

    const items = await Promise.all(
      offices.map(async (office) => {
        const state = await getEffectiveSubscriptionState(office._id as mongoose.Types.ObjectId);
        return {
          id: String(office._id),
          name: office.name,
          caName: office.caName,
          email: office.email,
          status: office.status,
          financialYear: office.financialYear,
          createdAt: office.createdAt,
          subscription: {
            plan: state.subscription.plan,
            status: state.subscription.status,
            limits: state.subscription.limits,
            startsAt: state.subscription.startsAt ?? null,
            trialEndsAt: state.subscription.trialEndsAt ?? null,
            currentPeriodEndsAt: state.subscription.currentPeriodEndsAt ?? null,
            gracePeriodEndsAt: state.subscription.gracePeriodEndsAt ?? null,
            cancelledAt: state.subscription.cancelledAt ?? null,
            paymentAdapterStatus: state.subscription.paymentAdapterStatus,
          },
          usage: state.usage,
          isWritable: state.isWritable,
          inGracePeriod: state.inGracePeriod,
        };
      }),
    );

    res.json({
      items,
      pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
    });
  } catch (err) {
    next(err);
  }
});

superAdminRouter.patch(
  '/offices/:officeId/status',
  validate({ params: officeIdParam, body: updateOfficeStatusSchema }),
  async (req, res, next) => {
    try {
      const office = await Office.findById(req.params.officeId);
      if (!office) {
        throw new NotFoundError('Office not found');
      }

      const previousStatus = office.status;
      office.status = req.body.status;
      await office.save();

      await recordAuditLog({
        officeId: office._id as mongoose.Types.ObjectId,
        actorUserId: req.auth!.userId,
        actorRole: 'SUPER_ADMIN',
        action: 'OFFICE_STATUS_UPDATED',
        targetType: 'Office',
        targetId: String(office._id),
        details: { previousStatus, newStatus: office.status, reason: req.body.reason ?? null },
        ipAddress: req.ip,
        userAgent: req.get('user-agent'),
      });

      res.json({
        office: {
          id: String(office._id),
          name: office.name,
          status: office.status,
        },
      });
    } catch (err) {
      next(err);
    }
  },
);

superAdminRouter.patch(
  '/offices/:officeId/subscription',
  validate({ params: officeIdParam, body: updateSubscriptionSchema }),
  async (req, res, next) => {
    try {
      const office = await Office.findById(req.params.officeId).select('_id name').lean();
      if (!office) {
        throw new NotFoundError('Office not found');
      }

      const state = await getEffectiveSubscriptionState(office._id as mongoose.Types.ObjectId);
      const sub = state.subscription;

      if (req.body.plan) {
        sub.plan = req.body.plan;
        if (req.body.applyPlanDefaults !== false && !req.body.limits) {
          sub.limits = { ...PLAN_DEFAULT_LIMITS[sub.plan] };
        }
      }

      if (req.body.limits) {
        sub.limits = {
          maxUsers: req.body.limits.maxUsers ?? sub.limits.maxUsers,
          maxClients: req.body.limits.maxClients ?? sub.limits.maxClients,
          maxStorageMb: req.body.limits.maxStorageMb ?? sub.limits.maxStorageMb,
          maxAiJobsPerMonth: req.body.limits.maxAiJobsPerMonth ?? sub.limits.maxAiJobsPerMonth,
          aiAuditEnabled: req.body.limits.aiAuditEnabled ?? sub.limits.aiAuditEnabled,
        };
      }

      if (req.body.status) {
        sub.status = req.body.status;
        if (req.body.status === 'CANCELLED') {
          sub.cancelledAt = new Date();
        } else if (req.body.status === 'ACTIVE') {
          sub.cancelledAt = undefined;
          if (!sub.startsAt) sub.startsAt = new Date();
        }
      }

      if (req.body.trialEndsAt !== undefined) {
        sub.trialEndsAt = req.body.trialEndsAt ? new Date(req.body.trialEndsAt) : undefined;
      }
      if (req.body.currentPeriodEndsAt !== undefined) {
        sub.currentPeriodEndsAt = req.body.currentPeriodEndsAt
          ? new Date(req.body.currentPeriodEndsAt)
          : undefined;
      }
      if (req.body.gracePeriodEndsAt !== undefined) {
        sub.gracePeriodEndsAt = req.body.gracePeriodEndsAt
          ? new Date(req.body.gracePeriodEndsAt)
          : undefined;
      }

      await sub.save();

      await recordAuditLog({
        officeId: office._id as mongoose.Types.ObjectId,
        actorUserId: req.auth!.userId,
        actorRole: 'SUPER_ADMIN',
        action: 'SUBSCRIPTION_UPDATED_BY_ADMIN',
        targetType: 'Subscription',
        targetId: String(sub._id),
        details: {
          plan: sub.plan,
          status: sub.status,
          limits: sub.limits,
          reason: req.body.reason ?? null,
        },
        ipAddress: req.ip,
        userAgent: req.get('user-agent'),
      });

      const updatedState = await getEffectiveSubscriptionState(office._id as mongoose.Types.ObjectId);
      res.json({
        subscription: {
          id: String(updatedState.subscription._id),
          plan: updatedState.subscription.plan,
          status: updatedState.subscription.status,
          limits: updatedState.subscription.limits,
          startsAt: updatedState.subscription.startsAt ?? null,
          trialEndsAt: updatedState.subscription.trialEndsAt ?? null,
          currentPeriodEndsAt: updatedState.subscription.currentPeriodEndsAt ?? null,
          gracePeriodEndsAt: updatedState.subscription.gracePeriodEndsAt ?? null,
          cancelledAt: updatedState.subscription.cancelledAt ?? null,
          paymentAdapterStatus: updatedState.subscription.paymentAdapterStatus,
        },
        usage: updatedState.usage,
        isWritable: updatedState.isWritable,
        inGracePeriod: updatedState.inGracePeriod,
        blockReason: updatedState.blockReason,
      });
    } catch (err) {
      next(err);
    }
  },
);

superAdminRouter.get('/audit-logs', async (req, res, next) => {
  try {
    const page = Math.max(1, Number(req.query.page ?? 1) || 1);
    const limit = Math.min(100, Math.max(1, Number(req.query.limit ?? 30) || 30));
    const filter: Record<string, unknown> = {};

    if (typeof req.query.officeId === 'string' && mongoose.isValidObjectId(req.query.officeId)) {
      filter.office_id = new mongoose.Types.ObjectId(req.query.officeId);
    }
    if (typeof req.query.action === 'string' && req.query.action.trim()) {
      filter.action = req.query.action.trim();
    }
    if (typeof req.query.status === 'string' && ['SUCCESS', 'DENIED', 'FAILURE'].includes(req.query.status)) {
      filter.status = req.query.status;
    }

    const [total, logs] = await Promise.all([
      AuditLog.countDocuments(filter),
      AuditLog.find(filter)
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .select('office_id actorRole action targetType targetId status createdAt')
        .lean(),
    ]);

    res.json({
      items: logs.map((l) => ({
        id: String(l._id),
        officeId: l.office_id ? String(l.office_id) : null,
        actorRole: l.actorRole ?? null,
        action: l.action,
        targetType: l.targetType,
        targetId: l.targetId ?? null,
        status: l.status,
        createdAt: l.createdAt,
      })),
      pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
    });
  } catch (err) {
    next(err);
  }
});

superAdminRouter.post(
  '/support-requests',
  validate({ body: createSupportAccessRequestSchema }),
  async (req, res, next) => {
    try {
      const office = await Office.findById(req.body.officeId).select('_id name').lean();
      if (!office) {
        throw new NotFoundError('Target office not found');
      }

      if (req.body.requestedScope === 'SPECIFIC_CLIENT') {
        if (!req.body.requestedClientId) {
          throw new AppError(
            'requestedClientId is required when requesting SPECIFIC_CLIENT scope',
            400,
            'CLIENT_ID_REQUIRED',
          );
        }
        const clientExists = await Client.exists({
          _id: new mongoose.Types.ObjectId(req.body.requestedClientId),
          office_id: office._id,
        });
        if (!clientExists) {
          throw new NotFoundError('Specified client not found in target office');
        }
      }

      const supportReq = await SupportRequest.create({
        office_id: office._id,
        requestedByUserId: req.auth!.userId,
        initiatedBy: 'SUPER_ADMIN',
        subject: req.body.subject.trim(),
        description: req.body.description.trim(),
        reason: req.body.reason.trim(),
        requestedScope: req.body.requestedScope,
        requestedDurationMinutes: req.body.requestedDurationMinutes,
        requestedClientId: req.body.requestedClientId
          ? new mongoose.Types.ObjectId(req.body.requestedClientId)
          : undefined,
        status: 'OPEN',
        accessGrant: {
          grantedToAdminId: req.auth!.userId,
          scope: 'NONE',
        },
      });

      const ownerMembership = await Membership.findOne({
        office_id: office._id,
        role: 'CA_OWNER',
        status: 'ACTIVE',
      })
        .select('userId')
        .lean();

      if (ownerMembership) {
        await Notification.create({
          office_id: office._id,
          recipientUserId: ownerMembership.userId,
          channel: 'IN_APP',
          title: 'Break-Glass Support Access Requested',
          message: `Platform support requested ${req.body.requestedScope} access for ${req.body.requestedDurationMinutes} minutes: ${req.body.subject.trim()}`,
          deliveryStatus: 'SENT',
          providerName: 'IN_APP',
          idempotencyKey: `support-request:${String(supportReq._id)}`,
        });
      }

      await recordAuditLog({
        officeId: office._id as mongoose.Types.ObjectId,
        actorUserId: req.auth!.userId,
        actorRole: 'SUPER_ADMIN',
        action: 'SUPPORT_ACCESS_REQUESTED',
        targetType: 'SupportRequest',
        targetId: String(supportReq._id),
        details: {
          requestedScope: supportReq.requestedScope,
          requestedDurationMinutes: supportReq.requestedDurationMinutes,
          reason: supportReq.reason,
        },
        ipAddress: req.ip,
        userAgent: req.get('user-agent'),
      });

      res.status(201).json({
        supportRequest: {
          id: String(supportReq._id),
          officeId: String(supportReq.office_id),
          officeName: office.name,
          initiatedBy: supportReq.initiatedBy,
          subject: supportReq.subject,
          reason: supportReq.reason,
          requestedScope: supportReq.requestedScope,
          requestedDurationMinutes: supportReq.requestedDurationMinutes,
          status: supportReq.status,
          createdAt: supportReq.createdAt,
        },
      });
    } catch (err) {
      next(err);
    }
  },
);

superAdminRouter.get('/support-requests', async (_req, res, next) => {
  try {
    const requests = await SupportRequest.find({}).sort({ createdAt: -1 }).limit(100).lean();
    const officeIds = Array.from(new Set(requests.map((r) => String(r.office_id))));
    const offices = await Office.find({ _id: { $in: officeIds } }).select('name email').lean();
    const officeMap = new Map(offices.map((o) => [String(o._id), o]));

    res.json({
      items: requests.map((r) => {
        const off = officeMap.get(String(r.office_id));
        const now = new Date();
        const isGrantActive =
          r.status === 'ACCESS_GRANTED' &&
          !r.accessGrant?.revokedAt &&
          Boolean(r.accessGrant?.expiresAt && r.accessGrant.expiresAt > now) &&
          r.accessGrant?.scope !== 'NONE';
        return {
          id: String(r._id),
          officeId: String(r.office_id),
          officeName: off?.name ?? 'Unknown Office',
          initiatedBy: r.initiatedBy ?? 'OFFICE',
          subject: r.subject,
          description: r.description,
          reason: r.reason ?? null,
          requestedScope: r.requestedScope ?? 'METADATA_ONLY',
          requestedDurationMinutes: r.requestedDurationMinutes ?? 60,
          requestedClientId: r.requestedClientId ? String(r.requestedClientId) : null,
          status: r.status,
          isGrantActive,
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
        };
      }),
    });
  } catch (err) {
    next(err);
  }
});

superAdminRouter.get(
  '/support-requests/:requestId/inspect',
  validate({ params: requestIdParam }),
  async (req, res, next) => {
    try {
      const supportReq = await SupportRequest.findById(req.params.requestId);
      if (!supportReq) {
        throw new NotFoundError('Support request not found');
      }

      const denyWithAudit = async (code: string, message: string): Promise<never> => {
        await recordAuditLog({
          officeId: supportReq.office_id,
          actorUserId: req.auth!.userId,
          actorRole: 'SUPER_ADMIN',
          action: 'SUPPORT_ACCESS_DENIED',
          targetType: 'SupportRequest',
          targetId: String(supportReq._id),
          status: 'DENIED',
          details: { code, currentStatus: supportReq.status },
          ipAddress: req.ip,
          userAgent: req.get('user-agent'),
        });
        throw new AppError(message, 403, code);
      };

      if (supportReq.status === 'DENIED') {
        await denyWithAudit('SUPPORT_ACCESS_DENIED_BY_OWNER', 'CA Owner denied this support request');
      }
      if (supportReq.accessGrant?.revokedAt || supportReq.status === 'CLOSED') {
        await denyWithAudit('SUPPORT_ACCESS_REVOKED', 'Support access grant has been revoked by CA Owner');
      }
      if (supportReq.status !== 'ACCESS_GRANTED' || !supportReq.accessGrant) {
        await denyWithAudit(
          'SUPPORT_ACCESS_NOT_APPROVED',
          'CA Owner approval is required before inspecting office diagnostics',
        );
      }

      const grant = supportReq.accessGrant!;
      if (
        grant.grantedToAdminId &&
        !grant.grantedToAdminId.equals(req.auth!.userId)
      ) {
        await denyWithAudit(
          'SUPPORT_ACCESS_WRONG_ADMIN',
          'This break-glass grant was issued to a different administrator',
        );
      }
      if (!grant.expiresAt || grant.expiresAt <= new Date()) {
        supportReq.status = 'CLOSED';
        await supportReq.save();
        await denyWithAudit('SUPPORT_ACCESS_EXPIRED', 'Time-limited support access has expired');
      }
      if (grant.scope === 'NONE') {
        await denyWithAudit('SUPPORT_ACCESS_NO_SCOPE', 'Approved scope is NONE');
      }

      const office = await Office.findById(supportReq.office_id)
        .select('name status financialYear timezone createdAt')
        .lean();
      if (!office) {
        throw new NotFoundError('Office not found');
      }

      let payload: Record<string, unknown>;
      if (grant.scope === 'METADATA_ONLY') {
        const [usersCount, clientsCount, documentsCount, openTasksCount, recentEvents] =
          await Promise.all([
            Membership.countDocuments({
              office_id: supportReq.office_id,
              status: { $ne: 'DEACTIVATED' },
            }),
            Client.countDocuments({ office_id: supportReq.office_id, status: { $ne: 'ARCHIVED' } }),
            DocumentRecord.countDocuments({
              office_id: supportReq.office_id,
              status: { $ne: 'DELETED' },
            }),
            Task.countDocuments({
              office_id: supportReq.office_id,
              status: { $in: ['PENDING', 'IN_PROGRESS', 'OVERDUE'] },
            }),
            AuditLog.find({ office_id: supportReq.office_id })
              .sort({ createdAt: -1 })
              .limit(10)
              .select('action targetType status createdAt')
              .lean(),
          ]);

        payload = {
          scope: 'METADATA_ONLY',
          office: {
            id: String(office._id),
            name: office.name,
            status: office.status,
            financialYear: office.financialYear,
            timezone: office.timezone,
          },
          counts: { usersCount, clientsCount, documentsCount, openTasksCount },
          recentEvents: recentEvents.map((e) => ({
            action: e.action,
            targetType: e.targetType,
            status: e.status,
            createdAt: e.createdAt,
          })),
          notice:
            'Break-glass METADATA_ONLY inspection: private financial documents, client records, and extracted values are strictly omitted.',
        };
      } else {
        if (!grant.targetClientId) {
          throw new ForbiddenError('Specific client scope missing targetClientId');
        }
        const client = await Client.findOne({
          _id: grant.targetClientId,
          office_id: supportReq.office_id,
        })
          .select('clientName businessName entityType financialYear panMasked status')
          .lean();
        if (!client) {
          throw new NotFoundError('Target client no longer exists');
        }
        const clientDocsMeta = await DocumentRecord.find({
          office_id: supportReq.office_id,
          clientId: client._id,
          status: { $ne: 'DELETED' },
        })
          .select('category financialYear status mimeType sizeBytes createdAt')
          .sort({ createdAt: -1 })
          .limit(25)
          .lean();

        payload = {
          scope: 'SPECIFIC_CLIENT',
          office: { id: String(office._id), name: office.name },
          clientMetadata: {
            id: String(client._id),
            clientName: client.clientName,
            businessName: client.businessName,
            entityType: client.entityType,
            financialYear: client.financialYear,
            panMasked: client.panMasked ?? null,
            status: client.status,
          },
          documentMetadataSummary: clientDocsMeta.map((d) => ({
            id: String(d._id),
            category: d.category,
            financialYear: d.financialYear,
            status: d.status,
            mimeType: d.mimeType,
            sizeBytes: d.sizeBytes,
            createdAt: d.createdAt,
          })),
          notice:
            'Break-glass SPECIFIC_CLIENT metadata inspection: raw file downloads and financial contents remain restricted.',
        };
      }

      supportReq.accessLogsCount = (supportReq.accessLogsCount ?? 0) + 1;
      await supportReq.save();

      await recordAuditLog({
        officeId: supportReq.office_id,
        actorUserId: req.auth!.userId,
        actorRole: 'SUPER_ADMIN',
        action: 'SUPPORT_ACCESS_INSPECTED',
        targetType: 'SupportRequest',
        targetId: String(supportReq._id),
        details: {
          scope: grant.scope,
          targetClientId: grant.targetClientId ? String(grant.targetClientId) : null,
          accessCount: supportReq.accessLogsCount,
        },
        ipAddress: req.ip,
        userAgent: req.get('user-agent'),
      });

      res.json({
        supportRequestId: String(supportReq._id),
        expiresAt: grant.expiresAt,
        accessLogsCount: supportReq.accessLogsCount,
        inspection: payload,
      });
    } catch (err) {
      next(err);
    }
  },
);
