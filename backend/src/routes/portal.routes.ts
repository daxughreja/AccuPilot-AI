import { Router } from 'express';
import { z } from 'zod';
import { authenticate, requireOfficeMember } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import { Client, DocumentRecord, DocumentRequest } from '../models/index.js';
import { recordAuditLog } from '../services/auditLogService.js';
import { ForbiddenError, NotFoundError } from '../utils/errors.js';

export const portalRouter = Router();

portalRouter.use(authenticate, requireOfficeMember, (req, _res, next) => {
  if (req.auth?.role !== 'CLIENT' || !req.auth.clientId) {
    next(new ForbiddenError('Client portal account required'));
    return;
  }
  next();
});

const updatePortalProfileSchema = z
  .object({
    phone: z.string().max(30).optional(),
    address: z.string().max(400).optional(),
  })
  .strict();

portalRouter.get('/overview', async (req, res, next) => {
  try {
    const officeId = req.auth!.officeId!;
    const clientId = req.auth!.clientId!;

    const [client, pendingRequestsCount, documentsCount, recentRequests] = await Promise.all([
      Client.findOne({ _id: clientId, office_id: officeId }).lean(),
      DocumentRequest.countDocuments({
        office_id: officeId,
        clientId,
        status: { $in: ['PENDING', 'REJECTED'] },
      }),
      DocumentRecord.countDocuments({
        office_id: officeId,
        clientId,
        clientVisible: true,
        status: { $nin: ['ARCHIVED', 'DELETED'] },
        isLatestVersion: true,
      }),
      DocumentRequest.find({ office_id: officeId, clientId })
        .sort({ createdAt: -1 })
        .limit(10)
        .lean(),
    ]);

    if (!client) {
      throw new NotFoundError('Client profile not found');
    }

    res.json({
      profile: {
        id: String(client._id),
        clientName: client.clientName,
        businessName: client.businessName,
        entityType: client.entityType,
        email: client.email,
        phone: client.phone,
        address: client.address,
        panMasked: client.panMasked,
        gstin: client.gstin,
        financialYear: client.financialYear,
      },
      metrics: {
        pendingRequestsCount,
        documentsCount,
      },
      recentRequests: recentRequests.map((r) => ({
        id: String(r._id),
        title: r.title,
        category: r.category,
        financialYear: r.financialYear,
        status: r.status,
        dueDate: r.dueDate,
        createdAt: r.createdAt,
      })),
    });
  } catch (err) {
    next(err);
  }
});

portalRouter.get('/requests', async (req, res, next) => {
  try {
    const requests = await DocumentRequest.find({
      office_id: req.auth!.officeId,
      clientId: req.auth!.clientId,
    })
      .sort({ createdAt: -1 })
      .lean();

    res.json({
      requests: requests.map((r) => ({
        id: String(r._id),
        title: r.title,
        description: r.description,
        category: r.category,
        financialYear: r.financialYear,
        status: r.status,
        dueDate: r.dueDate,
        fulfilledDocumentIds: r.fulfilledDocumentIds.map(String),
        clientResponseNote: r.clientResponseNote,
        reviewerNote: r.reviewerNote,
        createdAt: r.createdAt,
      })),
    });
  } catch (err) {
    next(err);
  }
});

portalRouter.get('/documents', async (req, res, next) => {
  try {
    const docs = await DocumentRecord.find({
      office_id: req.auth!.officeId,
      clientId: req.auth!.clientId,
      clientVisible: true,
      status: { $nin: ['ARCHIVED', 'DELETED'] },
      isLatestVersion: true,
    })
      .sort({ createdAt: -1 })
      .lean();

    res.json({
      documents: docs.map((d) => ({
        id: String(d._id),
        originalFileName: d.originalFileName,
        category: d.category,
        financialYear: d.financialYear,
        sizeBytes: d.sizeBytes,
        version: d.version,
        status: d.status,
        createdAt: d.createdAt,
      })),
    });
  } catch (err) {
    next(err);
  }
});

portalRouter.patch(
  '/profile',
  validate({ body: updatePortalProfileSchema }),
  async (req, res, next) => {
    try {
      const client = await Client.findOne({
        _id: req.auth!.clientId,
        office_id: req.auth!.officeId,
      });
      if (!client) throw new NotFoundError('Client not found');

      if (req.body.phone !== undefined) client.phone = req.body.phone;
      if (req.body.address !== undefined) client.address = req.body.address;
      await client.save();

      await recordAuditLog({
        officeId: req.auth!.officeId,
        actorUserId: req.auth!.userId,
        actorRole: req.auth!.role,
        action: 'PORTAL_PROFILE_UPDATED',
        targetType: 'Client',
        targetId: String(client._id),
        ipAddress: req.ip,
      });

      res.json({
        profile: {
          id: String(client._id),
          clientName: client.clientName,
          businessName: client.businessName,
          phone: client.phone,
          address: client.address,
        },
      });
    } catch (err) {
      next(err);
    }
  },
);
