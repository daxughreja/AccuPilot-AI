import { Router } from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import {
  authenticate,
  requireOfficeMember,
  verifyClientAccessForId,
} from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import {
  DocumentExtraction,
  DocumentRecord,
  EmployeeAssignment,
} from '../models/index.js';
import { recordAuditLog } from '../services/auditLogService.js';
import {
  extractDocumentViaService,
  fetchDocumentServiceCapabilities,
} from '../services/documentProcessingService.js';
import {
  assertSubscriptionAllowsAiJob,
  requireWritableSubscriptionMiddleware,
} from '../services/subscriptionService.js';
import { ForbiddenError, NotFoundError } from '../utils/errors.js';

export const extractionsRouter = Router();

extractionsRouter.use(authenticate, requireOfficeMember, requireWritableSubscriptionMiddleware);

function requireStaffWithDocOrAudit(
  req: Parameters<typeof verifyClientAccessForId>[0],
  mode: 'view' | 'review',
) {
  if (req.auth?.role === 'CA_OWNER') return;
  if (req.auth?.role !== 'EMPLOYEE') {
    throw new ForbiddenError('Staff office privileges required');
  }
  const perms = req.auth.permissions;
  if (mode === 'view') {
    if (!perms.includes('documents.view') && !perms.includes('audit.view')) {
      throw new ForbiddenError('Missing documents.view or audit.view permission');
    }
  } else {
    if (!perms.includes('audit.review') && !perms.includes('documents.upload')) {
      throw new ForbiddenError('Missing audit.review or documents.upload permission');
    }
  }
}

const docIdParam = z.object({
  documentId: z.string().refine((v) => mongoose.isValidObjectId(v), 'Invalid documentId'),
});

const extractionIdParam = z.object({
  extractionId: z.string().refine((v) => mongoose.isValidObjectId(v), 'Invalid extractionId'),
});

const reviewFieldSchema = z
  .object({
    fieldKey: z.string().min(1).max(80),
    action: z.enum(['VERIFIED', 'CORRECTED']),
    newValue: z.union([z.string(), z.number(), z.null()]).optional(),
    note: z.string().max(500).optional(),
  })
  .strict();

function serializeExtraction(doc: Record<string, unknown>) {
  const fields = Array.isArray(doc.extractedFields)
    ? (doc.extractedFields as Array<Record<string, unknown>>)
    : [];
  const verifiedCount = fields.filter((f) => f.verificationStatus === 'VERIFIED').length;
  const correctedCount = fields.filter((f) => f.verificationStatus === 'CORRECTED').length;
  const needsReviewCount = fields.filter(
    (f) =>
      f.verificationStatus === 'NEEDS_REVIEW' ||
      f.verificationStatus === 'MISSING_OR_UNREADABLE' ||
      f.verificationStatus === 'PENDING_VERIFICATION',
  ).length;

  return {
    id: String(doc._id),
    office_id: String(doc.office_id),
    clientId: String(doc.clientId),
    documentId: String(doc.documentId),
    documentVersion: doc.documentVersion,
    originalFileName: doc.originalFileName,
    documentType: doc.documentType,
    engineUsed: doc.engineUsed,
    ocrAvailable: doc.ocrAvailable,
    processingStatus: doc.processingStatus,
    overallConfidence: doc.overallConfidence,
    warnings: doc.warnings || [],
    extractedFields: fields,
    tabularRows: doc.tabularRows || [],
    textPreview: doc.textPreview,
    correctionHistory: doc.correctionHistory || [],
    verificationSummary: {
      totalFields: fields.length,
      verifiedCount,
      correctedCount,
      needsReviewCount,
    },
    lastReviewedAt: doc.lastReviewedAt,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

extractionsRouter.get('/capabilities', async (req, res, next) => {
  try {
    requireStaffWithDocOrAudit(req, 'view');
    const caps = await fetchDocumentServiceCapabilities();
    res.json(caps);
  } catch (err) {
    next(err);
  }
});

extractionsRouter.post(
  '/documents/:documentId/process',
  validate({ params: docIdParam }),
  async (req, res, next) => {
    try {
      requireStaffWithDocOrAudit(req, 'view');

      const doc = await DocumentRecord.findOne({
        _id: new mongoose.Types.ObjectId(req.params.documentId),
        office_id: req.auth!.officeId,
        status: { $nin: ['ARCHIVED', 'DELETED'] },
      });
      if (!doc) {
        throw new NotFoundError('Document not found');
      }

      await verifyClientAccessForId(req, String(doc.clientId));
      await assertSubscriptionAllowsAiJob(req.auth!.officeId!);

      const result = await extractDocumentViaService({
        storageKey: doc.storageKey,
        fileName: doc.originalFileName,
        mimeType: doc.mimeType,
      });

      const extraction = await DocumentExtraction.findOneAndUpdate(
        { office_id: req.auth!.officeId, documentId: doc._id },
        {
          $set: {
            office_id: req.auth!.officeId,
            clientId: doc.clientId,
            documentId: doc._id,
            documentVersion: doc.version,
            originalFileName: doc.originalFileName,
            documentType: result.documentType,
            engineUsed: result.engineUsed,
            ocrAvailable: result.ocrAvailable,
            processingStatus: result.processingStatus,
            overallConfidence: result.overallConfidence,
            warnings: result.warnings,
            extractedFields: result.extractedFields,
            tabularRows: result.tabularRows,
            textPreview: result.textPreview,
            processedByUserId: req.auth!.userId,
          },
        },
        { upsert: true, new: true },
      );

      if (result.processingStatus === 'COMPLETED') {
        doc.status = 'PROCESSED';
        await doc.save();
      }

      await recordAuditLog({
        officeId: req.auth!.officeId,
        actorUserId: req.auth!.userId,
        actorRole: req.auth!.role,
        action: 'DOCUMENT_EXTRACTED',
        targetType: 'DocumentExtraction',
        targetId: String(extraction._id),
        details: {
          documentId: String(doc._id),
          engineUsed: result.engineUsed,
          processingStatus: result.processingStatus,
          overallConfidence: result.overallConfidence,
        },
        ipAddress: req.ip,
      });

      res.status(201).json({
        extraction: serializeExtraction(
          extraction.toObject() as unknown as Record<string, unknown>,
        ),
      });
    } catch (err) {
      next(err);
    }
  },
);

extractionsRouter.get('/', async (req, res, next) => {
  try {
    requireStaffWithDocOrAudit(req, 'view');

    const filter: Record<string, unknown> = { office_id: req.auth!.officeId };
    const clientIdQuery = typeof req.query.clientId === 'string' ? req.query.clientId : undefined;

    if (req.auth!.role === 'EMPLOYEE') {
      const assignments = await EmployeeAssignment.find({
        office_id: req.auth!.officeId,
        employeeUserId: req.auth!.userId,
        isActive: true,
      }).select('clientId');
      const allowedIds = assignments.map((a) => a.clientId);

      if (clientIdQuery) {
        if (!mongoose.isValidObjectId(clientIdQuery)) throw new NotFoundError('Client not found');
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

    const docs = await DocumentExtraction.find(filter).sort({ createdAt: -1 }).limit(100).lean();
    res.json({
      extractions: docs.map((d) =>
        serializeExtraction(d as unknown as Record<string, unknown>),
      ),
    });
  } catch (err) {
    next(err);
  }
});

extractionsRouter.get(
  '/:extractionId',
  validate({ params: extractionIdParam }),
  async (req, res, next) => {
    try {
      requireStaffWithDocOrAudit(req, 'view');

      const extraction = await DocumentExtraction.findOne({
        _id: new mongoose.Types.ObjectId(req.params.extractionId),
        office_id: req.auth!.officeId,
      }).lean();

      if (!extraction) {
        throw new NotFoundError('Extraction record not found');
      }

      await verifyClientAccessForId(req, String(extraction.clientId));

      res.json({
        extraction: serializeExtraction(extraction as unknown as Record<string, unknown>),
      });
    } catch (err) {
      next(err);
    }
  },
);

extractionsRouter.patch(
  '/:extractionId/fields',
  validate({ params: extractionIdParam, body: reviewFieldSchema }),
  async (req, res, next) => {
    try {
      requireStaffWithDocOrAudit(req, 'review');

      const extraction = await DocumentExtraction.findOne({
        _id: new mongoose.Types.ObjectId(req.params.extractionId),
        office_id: req.auth!.officeId,
      });

      if (!extraction) {
        throw new NotFoundError('Extraction record not found');
      }

      await verifyClientAccessForId(req, String(extraction.clientId));

      const field = extraction.extractedFields.find((f) => f.fieldKey === req.body.fieldKey);
      const prevValue = field ? field.value : null;
      const nextValue =
        req.body.action === 'CORRECTED'
          ? (req.body.newValue ?? null)
          : (field?.value ?? null);

      if (field) {
        field.value = nextValue;
        field.verificationStatus = req.body.action;
        field.verifiedByUserId = req.auth!.userId;
        field.verifiedAt = new Date();
      } else {
        extraction.extractedFields.push({
          fieldKey: req.body.fieldKey,
          label: req.body.fieldKey,
          value: nextValue,
          sourceDocument: extraction.originalFileName,
          sourceReference: 'Human Entry',
          confidence: 1.0,
          verificationStatus: req.body.action,
          verifiedByUserId: req.auth!.userId,
          verifiedAt: new Date(),
        });
      }

      extraction.correctionHistory.push({
        fieldKey: req.body.fieldKey,
        previousValue: prevValue,
        newValue: nextValue,
        action: req.body.action,
        correctedByUserId: req.auth!.userId,
        correctedByRole: req.auth!.role!,
        note: req.body.note,
        timestamp: new Date(),
      });
      extraction.lastReviewedByUserId = req.auth!.userId;
      extraction.lastReviewedAt = new Date();
      await extraction.save();

      await recordAuditLog({
        officeId: req.auth!.officeId,
        actorUserId: req.auth!.userId,
        actorRole: req.auth!.role,
        action: 'EXTRACTION_FIELD_REVIEWED',
        targetType: 'DocumentExtraction',
        targetId: String(extraction._id),
        details: {
          fieldKey: req.body.fieldKey,
          action: req.body.action,
          previousValue: prevValue,
          newValue: nextValue,
        },
        ipAddress: req.ip,
      });

      res.json({
        extraction: serializeExtraction(
          extraction.toObject() as unknown as Record<string, unknown>,
        ),
      });
    } catch (err) {
      next(err);
    }
  },
);
