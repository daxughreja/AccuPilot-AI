import { Router } from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import {
  authenticate,
  requireOfficeMember,
  requireOwner,
} from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import {
  AuditLog,
  Client,
  DocumentRecord,
  EmployeeAssignment,
  Membership,
  Office,
  Subscription,
} from '../models/index.js';
import { recordAuditLog } from '../services/auditLogService.js';
import { getEffectiveSubscriptionState } from '../services/subscriptionService.js';
import { ForbiddenError, NotFoundError } from '../utils/errors.js';
import { readPrivateFile, savePrivateFile } from '../utils/storage.js';

export const officeRouter = Router();

officeRouter.use(authenticate, requireOfficeMember);

const updateOfficeSchema = z
  .object({
    name: z.string().min(2).max(160).optional(),
    caName: z.string().min(2).max(120).optional(),
    phone: z.string().max(30).optional(),
    address: z.string().max(400).optional(),
    financialYear: z.string().min(4).max(20).optional(),
    timezone: z.string().min(2).max(64).optional(),
    settings: z
      .object({
        aiExternalEnabled: z.boolean().optional(),
        requireTwoStepAuditApproval: z.boolean().optional(),
        defaultAuditCategories: z.array(z.string().min(1).max(60)).max(20).optional(),
      })
      .strict()
      .optional(),
    notificationPreferences: z
      .object({
        emailEnabled: z.boolean().optional(),
        inAppEnabled: z.boolean().optional(),
        smsEnabled: z.boolean().optional(),
        whatsappEnabled: z.boolean().optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

const uploadLogoSchema = z
  .object({
    fileName: z.string().min(3).max(120),
    mimeType: z.enum(['image/png', 'image/jpeg']),
    contentBase64: z.string().min(10),
  })
  .strict();

function requireOwnerOrSettingsManage(req: Parameters<typeof requireOwner>[0]) {
  if (req.auth?.role === 'CA_OWNER') return true;
  if (req.auth?.role === 'EMPLOYEE' && req.auth.permissions.includes('settings.manage')) {
    return true;
  }
  return false;
}

officeRouter.get('/profile', async (req, res, next) => {
  try {
    const office = await Office.findById(req.auth!.officeId).lean();
    if (!office) {
      throw new NotFoundError('Office not found');
    }
    const subscription = await Subscription.findOne({ office_id: req.auth!.officeId }).lean();
    res.json({
      office: {
        id: String(office._id),
        name: office.name,
        slug: office.slug,
        caName: office.caName,
        email: office.email,
        phone: office.phone,
        address: office.address,
        hasLogo: Boolean(office.logoStorageKey),
        financialYear: office.financialYear,
        timezone: office.timezone,
        status: office.status,
        settings: office.settings,
        notificationPreferences: office.notificationPreferences,
        createdAt: office.createdAt,
      },
      subscription: subscription
        ? {
            plan: subscription.plan,
            status: subscription.status,
            limits: subscription.limits,
            trialEndsAt: subscription.trialEndsAt,
          }
        : null,
    });
  } catch (err) {
    next(err);
  }
});

officeRouter.patch(
  '/profile',
  validate({ body: updateOfficeSchema }),
  async (req, res, next) => {
    try {
      if (!requireOwnerOrSettingsManage(req)) {
        throw new ForbiddenError('Owner or settings.manage permission required');
      }

      const office = await Office.findById(req.auth!.officeId);
      if (!office) {
        throw new NotFoundError('Office not found');
      }

      if (req.body.name !== undefined) office.name = req.body.name.trim();
      if (req.body.caName !== undefined) office.caName = req.body.caName.trim();
      if (req.body.phone !== undefined) office.phone = req.body.phone.trim();
      if (req.body.address !== undefined) office.address = req.body.address.trim();
      if (req.body.financialYear !== undefined) office.financialYear = req.body.financialYear.trim();
      if (req.body.timezone !== undefined) office.timezone = req.body.timezone.trim();

      if (req.body.settings) {
        office.settings = {
          ...office.settings,
          ...req.body.settings,
        };
      }
      if (req.body.notificationPreferences) {
        office.notificationPreferences = {
          ...office.notificationPreferences,
          ...req.body.notificationPreferences,
        };
      }

      await office.save();

      await recordAuditLog({
        officeId: req.auth!.officeId,
        actorUserId: req.auth!.userId,
        actorRole: req.auth!.role,
        action: 'OFFICE_PROFILE_UPDATED',
        targetType: 'Office',
        targetId: String(office._id),
        ipAddress: req.ip,
      });

      res.json({
        office: {
          id: String(office._id),
          name: office.name,
          slug: office.slug,
          caName: office.caName,
          email: office.email,
          phone: office.phone,
          address: office.address,
          hasLogo: Boolean(office.logoStorageKey),
          financialYear: office.financialYear,
          timezone: office.timezone,
          status: office.status,
          settings: office.settings,
          notificationPreferences: office.notificationPreferences,
        },
      });
    } catch (err) {
      next(err);
    }
  },
);

officeRouter.post(
  '/logo',
  validate({ body: uploadLogoSchema }),
  async (req, res, next) => {
    try {
      if (!requireOwnerOrSettingsManage(req)) {
        throw new ForbiddenError('Owner or settings.manage permission required');
      }

      const buffer = Buffer.from(req.body.contentBase64, 'base64');
      if (buffer.length === 0 || buffer.length > 2 * 1024 * 1024) {
        res.status(400).json({
          error: { code: 'INVALID_LOGO_SIZE', message: 'Logo must be between 1 byte and 2 MB' },
        });
        return;
      }

      const isPng =
        buffer.length >= 8 &&
        buffer[0] === 0x89 &&
        buffer[1] === 0x50 &&
        buffer[2] === 0x4e &&
        buffer[3] === 0x47;
      const isJpg =
        buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;

      if (
        (req.body.mimeType === 'image/png' && !isPng) ||
        (req.body.mimeType === 'image/jpeg' && !isJpg)
      ) {
        res.status(400).json({
          error: { code: 'INVALID_FILE_SIGNATURE', message: 'Logo image bytes do not match MIME type' },
        });
        return;
      }

      const { storageKey } = await savePrivateFile({
        officeId: String(req.auth!.officeId),
        clientId: 'office-branding',
        extension: req.body.mimeType === 'image/png' ? 'png' : 'jpg',
        buffer,
      });

      await Office.updateOne(
        { _id: req.auth!.officeId },
        { $set: { logoStorageKey: storageKey } },
      );

      await recordAuditLog({
        officeId: req.auth!.officeId,
        actorUserId: req.auth!.userId,
        actorRole: req.auth!.role,
        action: 'OFFICE_LOGO_UPDATED',
        targetType: 'Office',
        targetId: String(req.auth!.officeId),
        ipAddress: req.ip,
      });

      res.json({ hasLogo: true });
    } catch (err) {
      next(err);
    }
  },
);

officeRouter.get('/logo', async (req, res, next) => {
  try {
    const office = await Office.findById(req.auth!.officeId).select('logoStorageKey');
    if (!office?.logoStorageKey) {
      throw new NotFoundError('Office logo not set');
    }
    const bytes = await readPrivateFile(office.logoStorageKey);
    const isPng = office.logoStorageKey.endsWith('.png');
    res.setHeader('Content-Type', isPng ? 'image/png' : 'image/jpeg');
    res.send(bytes);
  } catch (err) {
    next(err);
  }
});

officeRouter.get('/dashboard', async (req, res, next) => {
  try {
    const officeId = req.auth!.officeId!;
    const role = req.auth!.role!;

    let allowedClientIds: mongoose.Types.ObjectId[] | null = null;
    if (role === 'EMPLOYEE') {
      const assignments = await EmployeeAssignment.find({
        office_id: officeId,
        employeeUserId: req.auth!.userId,
        isActive: true,
      }).select('clientId');
      allowedClientIds = assignments.map((a) => a.clientId);
    } else if (role === 'CLIENT') {
      allowedClientIds = req.auth!.clientId ? [req.auth!.clientId] : [];
    }

    const clientScope = allowedClientIds ? { _id: { $in: allowedClientIds } } : {};
    const docScope = allowedClientIds ? { clientId: { $in: allowedClientIds } } : {};

    const [
      activeClients,
      archivedClients,
      activeEmployees,
      invitedEmployees,
      documentsCount,
      subscription,
      recentActivity,
    ] = await Promise.all([
      Client.countDocuments({ office_id: officeId, status: 'ACTIVE', ...clientScope }),
      Client.countDocuments({ office_id: officeId, status: 'ARCHIVED', ...clientScope }),
      role === 'CLIENT'
        ? Promise.resolve(0)
        : Membership.countDocuments({ office_id: officeId, role: 'EMPLOYEE', status: 'ACTIVE' }),
      role === 'CLIENT'
        ? Promise.resolve(0)
        : Membership.countDocuments({ office_id: officeId, role: 'EMPLOYEE', status: 'INVITED' }),
      DocumentRecord.countDocuments({ office_id: officeId, status: { $ne: 'ARCHIVED' }, ...docScope }),
      Subscription.findOne({ office_id: officeId }).lean(),
      role === 'CA_OWNER'
        ? AuditLog.find({ office_id: officeId })
            .sort({ createdAt: -1 })
            .limit(12)
            .select('action targetType targetId status actorRole createdAt')
            .lean()
        : AuditLog.find({ office_id: officeId, actorUserId: req.auth!.userId })
            .sort({ createdAt: -1 })
            .limit(8)
            .select('action targetType targetId status actorRole createdAt')
            .lean(),
    ]);

    res.json({
      metrics: {
        activeClients,
        archivedClients,
        activeEmployees,
        invitedEmployees,
        documentsCount,
      },
      subscription: subscription
        ? {
            plan: subscription.plan,
            status: subscription.status,
            limits: subscription.limits,
          }
        : null,
      recentActivity: recentActivity.map((a) => ({
        id: String(a._id),
        action: a.action,
        targetType: a.targetType,
        targetId: a.targetId,
        status: a.status,
        actorRole: a.actorRole,
        createdAt: a.createdAt,
      })),
    });
  } catch (err) {
    next(err);
  }
});

officeRouter.get('/subscription', async (req, res, next) => {
  try {
    const state = await getEffectiveSubscriptionState(req.auth!.officeId!);
    res.json({
      subscription: {
        id: String(state.subscription._id),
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
      blockReason: state.blockReason,
    });
  } catch (err) {
    next(err);
  }
});
