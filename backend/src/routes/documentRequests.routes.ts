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
import { DocumentRequest, EmployeeAssignment } from '../models/index.js';
import { recordAuditLog } from '../services/auditLogService.js';
import { requireWritableSubscriptionMiddleware } from '../services/subscriptionService.js';
import { ForbiddenError, NotFoundError } from '../utils/errors.js';

export const documentRequestsRouter = Router();

documentRequestsRouter.use(authenticate, requireOfficeMember, requireWritableSubscriptionMiddleware);

const createRequestSchema = z
  .object({
    clientId: z.string().refine((v) => mongoose.isValidObjectId(v), 'Invalid clientId'),
    financialYear: z.string().min(4).max(20).default('2025-26'),
    title: z.string().min(2).max(180),
    description: z.string().max(2000).optional(),
    category: z.string().min(1).max(80).default('GENERAL'),
    dueDate: z.string().datetime().optional(),
  })
  .strict();

const requestIdParam = z.object({
  requestId: z.string().refine((v) => mongoose.isValidObjectId(v), 'Invalid requestId'),
});

const respondSchema = z
  .object({
    clientResponseNote: z.string().min(1).max(1000),
  })
  .strict();

const reviewSchema = z
  .object({
    status: z.enum(['APPROVED', 'REJECTED', 'CANCELLED']),
    reviewerNote: z.string().max(1000).optional(),
  })
  .strict();

function serializeRequest(doc: Record<string, unknown>) {
  return {
    id: String(doc._id),
    office_id: String(doc.office_id),
    clientId: String(doc.clientId),
    financialYear: doc.financialYear,
    title: doc.title,
    description: doc.description,
    category: doc.category,
    dueDate: doc.dueDate,
    status: doc.status,
    requestedByUserId: String(doc.requestedByUserId),
    fulfilledDocumentIds: Array.isArray(doc.fulfilledDocumentIds)
      ? doc.fulfilledDocumentIds.map(String)
      : [],
    clientResponseNote: doc.clientResponseNote,
    reviewerNote: doc.reviewerNote,
    reviewedByUserId: doc.reviewedByUserId ? String(doc.reviewedByUserId) : undefined,
    reviewedAt: doc.reviewedAt,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

documentRequestsRouter.get('/', async (req, res, next) => {
  try {
    const filter: Record<string, unknown> = { office_id: req.auth!.officeId };
    const clientIdQuery = typeof req.query.clientId === 'string' ? req.query.clientId : undefined;

    if (req.auth!.role === 'CLIENT') {
      if (!req.auth!.clientId) {
        res.json({ requests: [] });
        return;
      }
      filter.clientId = req.auth!.clientId;
    } else if (req.auth!.role === 'EMPLOYEE') {
      if (!req.auth!.permissions.includes('documents.view')) {
        throw new ForbiddenError('Missing documents.view permission');
      }
      const assignments = await EmployeeAssignment.find({
        office_id: req.auth!.officeId,
        employeeUserId: req.auth!.userId,
        isActive: true,
      }).select('clientId');
      const allowedIds = assignments.map((a) => a.clientId);

      if (clientIdQuery) {
        if (!mongoose.isValidObjectId(clientIdQuery)) {
          throw new NotFoundError('Client not found');
        }
        const reqClientObj = new mongoose.Types.ObjectId(clientIdQuery);
        if (!allowedIds.some((id) => id.equals(reqClientObj))) {
          throw new ForbiddenError('You are not assigned to this client');
        }
        filter.clientId = reqClientObj;
      } else {
        filter.clientId = { $in: allowedIds };
      }
    } else if (clientIdQuery && mongoose.isValidObjectId(clientIdQuery)) {
      filter.clientId = new mongoose.Types.ObjectId(clientIdQuery);
    }

    const docs = await DocumentRequest.find(filter).sort({ createdAt: -1 }).lean();
    res.json({
      requests: docs.map((d) => serializeRequest(d as unknown as Record<string, unknown>)),
    });
  } catch (err) {
    next(err);
  }
});

documentRequestsRouter.post(
  '/',
  requirePermission('documents.upload'),
  validate({ body: createRequestSchema }),
  async (req, res, next) => {
    try {
      await verifyClientAccessForId(req, req.body.clientId);

      const docReq = await DocumentRequest.create({
        office_id: req.auth!.officeId,
        clientId: new mongoose.Types.ObjectId(req.body.clientId),
        financialYear: req.body.financialYear,
        title: req.body.title.trim(),
        description: req.body.description,
        category: req.body.category.trim().toUpperCase().replace(/\s+/g, '_'),
        dueDate: req.body.dueDate ? new Date(req.body.dueDate) : undefined,
        requestedByUserId: req.auth!.userId,
      });

      await recordAuditLog({
        officeId: req.auth!.officeId,
        actorUserId: req.auth!.userId,
        actorRole: req.auth!.role,
        action: 'DOCUMENT_REQUEST_CREATED',
        targetType: 'DocumentRequest',
        targetId: String(docReq._id),
        details: { clientId: req.body.clientId, title: docReq.title },
        ipAddress: req.ip,
      });

      res.status(201).json({
        request: serializeRequest(docReq.toObject() as unknown as Record<string, unknown>),
      });
    } catch (err) {
      next(err);
    }
  },
);

documentRequestsRouter.patch(
  '/:requestId/respond',
  validate({ params: requestIdParam, body: respondSchema }),
  async (req, res, next) => {
    try {
      const docReq = await DocumentRequest.findOne({
        _id: new mongoose.Types.ObjectId(req.params.requestId),
        office_id: req.auth!.officeId,
      });
      if (!docReq) {
        throw new NotFoundError('Document request not found');
      }

      await verifyClientAccessForId(req, String(docReq.clientId));

      docReq.clientResponseNote = req.body.clientResponseNote;
      if (docReq.status === 'PENDING' || docReq.status === 'REJECTED') {
        docReq.status = 'SUBMITTED';
      }
      await docReq.save();

      await recordAuditLog({
        officeId: req.auth!.officeId,
        actorUserId: req.auth!.userId,
        actorRole: req.auth!.role,
        action: 'DOCUMENT_REQUEST_RESPONDED',
        targetType: 'DocumentRequest',
        targetId: String(docReq._id),
        ipAddress: req.ip,
      });

      res.json({
        request: serializeRequest(docReq.toObject() as unknown as Record<string, unknown>),
      });
    } catch (err) {
      next(err);
    }
  },
);

documentRequestsRouter.patch(
  '/:requestId/review',
  requirePermission('documents.view'),
  validate({ params: requestIdParam, body: reviewSchema }),
  async (req, res, next) => {
    try {
      const docReq = await DocumentRequest.findOne({
        _id: new mongoose.Types.ObjectId(req.params.requestId),
        office_id: req.auth!.officeId,
      });
      if (!docReq) {
        throw new NotFoundError('Document request not found');
      }

      await verifyClientAccessForId(req, String(docReq.clientId));

      docReq.status = req.body.status;
      docReq.reviewerNote = req.body.reviewerNote;
      docReq.reviewedByUserId = req.auth!.userId;
      docReq.reviewedAt = new Date();
      await docReq.save();

      await recordAuditLog({
        officeId: req.auth!.officeId,
        actorUserId: req.auth!.userId,
        actorRole: req.auth!.role,
        action: 'DOCUMENT_REQUEST_REVIEWED',
        targetType: 'DocumentRequest',
        targetId: String(docReq._id),
        details: { status: req.body.status },
        ipAddress: req.ip,
      });

      res.json({
        request: serializeRequest(docReq.toObject() as unknown as Record<string, unknown>),
      });
    } catch (err) {
      next(err);
    }
  },
);
