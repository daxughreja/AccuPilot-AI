import crypto from 'node:crypto';
import fsSync from 'node:fs';
import path from 'node:path';
import { Router } from 'express';
import mongoose from 'mongoose';
import multer from 'multer';
import { z } from 'zod';
import { env } from '../config/env.js';
import {
  authenticate,
  requireOfficeMember,
  requirePermission,
  verifyClientAccessForId,
} from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import { DocumentRecord, DocumentRequest } from '../models/index.js';
import { EmployeeAssignment } from '../models/EmployeeAssignment.js';
import { recordAuditLog } from '../services/auditLogService.js';
import {
  assertSubscriptionAllowsStorageAdd,
  requireWritableSubscriptionMiddleware,
} from '../services/subscriptionService.js';
import { AppError, ForbiddenError, NotFoundError } from '../utils/errors.js';
import { validateUploadedDocumentFile } from '../utils/fileValidation.js';
import {
  cleanupFiles,
  createPrivateReadStream,
  getStagingStorageRoot,
  promoteStagedFileToPrivateStorage,
} from '../utils/storage.js';

export const documentsRouter = Router();

documentsRouter.use(authenticate, requireOfficeMember, requireWritableSubscriptionMiddleware);

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    const dir = getStagingStorageRoot();
    fsSync.mkdirSync(dir, { recursive: true });
    cb(null, dir);
  },
  filename: (_req, _file, cb) => {
    cb(null, `${crypto.randomUUID()}.part`);
  },
});

function getUploadMiddleware() {
  const maxBytes = env.MAX_FILE_SIZE_MB * 1024 * 1024;
  return multer({
    storage,
    limits: {
      fileSize: maxBytes,
      files: 10,
    },
  }).fields([
    { name: 'files', maxCount: 10 },
    { name: 'file', maxCount: 1 },
  ]);
}

const uploadBodySchema = z
  .object({
    clientId: z.string().refine((v) => mongoose.isValidObjectId(v), 'Invalid clientId'),
    category: z.string().min(1).max(80).default('GENERAL'),
    financialYear: z.string().min(4).max(20).default('2025-26'),
    description: z.string().max(1000).optional(),
    tags: z.string().max(500).optional(),
    clientVisible: z
      .enum(['true', 'false'])
      .optional()
      .transform((v) => (v === undefined ? true : v === 'true')),
    documentGroupId: z.string().max(120).optional(),
    requestId: z
      .string()
      .refine((v) => mongoose.isValidObjectId(v), 'Invalid requestId')
      .optional(),
  })
  .strict();

const listQuerySchema = z
  .object({
    clientId: z
      .string()
      .refine((v) => mongoose.isValidObjectId(v), 'Invalid clientId')
      .optional(),
    financialYear: z.string().max(20).optional(),
    category: z.string().max(80).optional(),
    search: z.string().max(120).optional(),
    status: z
      .enum(['UPLOADED', 'PROCESSING', 'PROCESSED', 'VERIFIED', 'ARCHIVED', 'DELETED', 'ACTIVE_ONLY'])
      .default('ACTIVE_ONLY'),
    latestOnly: z
      .enum(['true', 'false'])
      .default('true')
      .transform((v) => v === 'true'),
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(25),
  })
  .strict();

const docIdParam = z.object({
  documentId: z.string().refine((v) => mongoose.isValidObjectId(v), 'Invalid documentId'),
});

const deleteBodySchema = z
  .object({
    reason: z.string().max(500).optional(),
  })
  .strict();

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function serializeDocument(doc: Record<string, unknown>) {
  return {
    id: String(doc._id),
    office_id: String(doc.office_id),
    clientId: String(doc.clientId),
    financialYear: doc.financialYear,
    category: doc.category,
    folderPath: doc.folderPath,
    documentGroupId: doc.documentGroupId,
    originalFileName: doc.originalFileName,
    mimeType: doc.mimeType,
    extension: doc.extension,
    sizeBytes: doc.sizeBytes,
    sha256: doc.sha256,
    version: doc.version,
    previousVersionId: doc.previousVersionId ? String(doc.previousVersionId) : undefined,
    isLatestVersion: doc.isLatestVersion,
    originalImmutablePreserved: doc.originalImmutablePreserved,
    description: doc.description,
    tags: doc.tags || [],
    status: doc.status,
    clientVisible: doc.clientVisible,
    uploadedByUserId: String(doc.uploadedByUserId),
    requestId: doc.requestId ? String(doc.requestId) : undefined,
    archivedAt: doc.archivedAt,
    deletedAt: doc.deletedAt,
    deletionReason: doc.deletionReason,
    history: doc.history || [],
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

documentsRouter.post(
  '/upload',
  (req, res, next) => {
    if (req.auth?.role === 'CLIENT') {
      next();
      return;
    }
    requirePermission('documents.upload')(req, res, next);
  },
  (req, res, next) => {
    getUploadMiddleware()(req, res, (err) => {
      if (err) {
        next(err);
        return;
      }
      next();
    });
  },
  async (req, res, next) => {
    const fileMap = req.files as Record<string, Express.Multer.File[]> | undefined;
    const uploadedFiles: Express.Multer.File[] = [
      ...(fileMap?.files || []),
      ...(fileMap?.file || []),
    ];
    const stagedPaths = uploadedFiles.map((f) => f.path);

    try {
      if (uploadedFiles.length === 0) {
        throw new AppError('No files attached in multipart upload', 400, 'NO_FILES');
      }

      const body = uploadBodySchema.parse(req.body);
      await verifyClientAccessForId(req, body.clientId);

      const clientObjId = new mongoose.Types.ObjectId(body.clientId);
      const maxBytes = env.MAX_FILE_SIZE_MB * 1024 * 1024;

      if (body.documentGroupId && uploadedFiles.length > 1) {
        throw new AppError(
          'Uploading a new version accepts one file at a time',
          400,
          'MULTIPLE_VERSION_FILES',
        );
      }

      let targetRequest = null;
      if (body.requestId) {
        targetRequest = await DocumentRequest.findOne({
          _id: new mongoose.Types.ObjectId(body.requestId),
          office_id: req.auth!.officeId,
          clientId: clientObjId,
        });
        if (!targetRequest) {
          throw new NotFoundError('Document request not found for this client');
        }
      }

      // Validate all files BEFORE promoting any to private storage
      const validatedFiles: Array<{
        file: Express.Multer.File;
        safeName: string;
        ext: string;
      }> = [];

      for (const file of uploadedFiles) {
        const safeName = path.basename(file.originalname).trim() || 'document';
        const ext = safeName.split('.').pop()?.toLowerCase() || '';
        const check = await validateUploadedDocumentFile({
          filePath: file.path,
          extension: ext,
          mimeType: file.mimetype,
          sizeBytes: file.size,
          maxBytes,
        });
        if (!check.valid) {
          throw new AppError(check.message || 'Invalid file', 400, check.code || 'INVALID_FILE');
        }
        validatedFiles.push({ file, safeName, ext });
      }

      const totalUploadBytes = validatedFiles.reduce((sum, item) => sum + item.file.size, 0);
      await assertSubscriptionAllowsStorageAdd(req.auth!.officeId!, totalUploadBytes);

      const createdDocs = [];
      const parsedTags = body.tags
        ? body.tags
            .split(',')
            .map((t) => t.trim())
            .filter(Boolean)
        : [];

      for (const item of validatedFiles) {
        let documentGroupId = body.documentGroupId || crypto.randomUUID();
        let version = 1;
        let previousVersionId: mongoose.Types.ObjectId | undefined;
        let historyAction: 'UPLOADED' | 'VERSION_UPLOADED' = 'UPLOADED';

        if (body.documentGroupId) {
          const prevLatest = await DocumentRecord.findOne({
            office_id: req.auth!.officeId,
            clientId: clientObjId,
            documentGroupId: body.documentGroupId,
            isLatestVersion: true,
          }).sort({ version: -1 });

          if (!prevLatest) {
            throw new NotFoundError('Original document group not found for versioning');
          }

          version = prevLatest.version + 1;
          previousVersionId = prevLatest._id as mongoose.Types.ObjectId;
          historyAction = 'VERSION_UPLOADED';

          // Never modify the original file; only flip latest pointer
          prevLatest.isLatestVersion = false;
          await prevLatest.save();
        }

        const { storageKey, sha256, sizeBytes } = await promoteStagedFileToPrivateStorage({
          stagedFilePath: item.file.path,
          officeId: String(req.auth!.officeId),
          clientId: body.clientId,
          extension: item.ext,
        });

        const safeCategory = body.category.trim().toUpperCase().replace(/\s+/g, '_');
        const folderPath = `${body.financialYear.trim()}/${safeCategory}`;

        const doc = await DocumentRecord.create({
          office_id: req.auth!.officeId,
          clientId: clientObjId,
          financialYear: body.financialYear.trim(),
          category: safeCategory,
          folderPath,
          documentGroupId,
          originalFileName: item.safeName,
          mimeType: item.file.mimetype,
          extension: item.ext,
          sizeBytes,
          storageKey,
          sha256,
          version,
          previousVersionId,
          isLatestVersion: true,
          originalImmutablePreserved: true,
          description: body.description,
          tags: parsedTags,
          clientVisible: req.auth!.role === 'CLIENT' ? true : body.clientVisible,
          uploadedByUserId: req.auth!.userId,
          requestId: targetRequest?._id,
          history: [
            {
              action: historyAction,
              actorUserId: req.auth!.userId,
              actorRole: req.auth!.role!,
              timestamp: new Date(),
              details:
                historyAction === 'VERSION_UPLOADED'
                  ? `Uploaded version ${version} (${item.safeName})`
                  : `Uploaded initial version (${item.safeName})`,
            },
          ],
        });

        createdDocs.push(doc);

        await recordAuditLog({
          officeId: req.auth!.officeId,
          actorUserId: req.auth!.userId,
          actorRole: req.auth!.role,
          action: historyAction === 'VERSION_UPLOADED' ? 'DOCUMENT_VERSION_UPLOADED' : 'DOCUMENT_UPLOADED',
          targetType: 'Document',
          targetId: String(doc._id),
          details: {
            clientId: body.clientId,
            fileName: item.safeName,
            version,
            folderPath,
          },
          ipAddress: req.ip,
        });
      }

      if (targetRequest) {
        const docIds = createdDocs.map((d) => d._id as mongoose.Types.ObjectId);
        targetRequest.fulfilledDocumentIds.push(...docIds);
        if (targetRequest.status === 'PENDING' || targetRequest.status === 'REJECTED') {
          targetRequest.status = 'SUBMITTED';
        }
        await targetRequest.save();
      }

      const serialized = createdDocs.map((d) =>
        serializeDocument(d.toObject() as unknown as Record<string, unknown>),
      );

      res.status(201).json({
        document: serialized[0],
        documents: serialized,
      });
    } catch (err) {
      await cleanupFiles(stagedPaths);
      next(err);
    }
  },
);

documentsRouter.get('/', validate({ query: listQuerySchema }), async (req, res, next) => {
  try {
    const query = req.query as unknown as z.infer<typeof listQuerySchema>;
    const filter: Record<string, unknown> = { office_id: req.auth!.officeId };

    if (query.status === 'ACTIVE_ONLY') {
      filter.status = { $nin: ['ARCHIVED', 'DELETED'] };
    } else {
      filter.status = query.status;
    }

    if (query.latestOnly) {
      filter.isLatestVersion = true;
    }

    if (query.financialYear) {
      filter.financialYear = query.financialYear;
    }
    if (query.category) {
      filter.category = query.category.trim().toUpperCase().replace(/\s+/g, '_');
    }
    if (query.search && query.search.trim()) {
      const rx = new RegExp(escapeRegex(query.search.trim()), 'i');
      filter.$or = [{ originalFileName: rx }, { description: rx }, { tags: rx }, { category: rx }];
    }

    if (req.auth!.role === 'CLIENT') {
      if (!req.auth!.clientId) {
        res.json({
          documents: [],
          folders: [],
          pagination: { page: query.page, limit: query.limit, total: 0, totalPages: 0 },
        });
        return;
      }
      filter.clientId = req.auth!.clientId;
      filter.clientVisible = true;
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

      if (query.clientId) {
        const reqClientObjId = new mongoose.Types.ObjectId(query.clientId);
        if (!allowedIds.some((id) => id.equals(reqClientObjId))) {
          throw new ForbiddenError('You are not assigned to this client');
        }
        filter.clientId = reqClientObjId;
      } else {
        filter.clientId = { $in: allowedIds };
      }
    } else if (query.clientId) {
      filter.clientId = new mongoose.Types.ObjectId(query.clientId);
    }

    const skip = (query.page - 1) * query.limit;
    const [docs, total, folderAgg] = await Promise.all([
      DocumentRecord.find(filter).sort({ createdAt: -1 }).skip(skip).limit(query.limit).lean(),
      DocumentRecord.countDocuments(filter),
      DocumentRecord.aggregate([
        { $match: { office_id: req.auth!.officeId, ...(filter.clientId ? { clientId: filter.clientId } : {}), status: { $nin: ['DELETED'] }, isLatestVersion: true } },
        {
          $group: {
            _id: { financialYear: '$financialYear', category: '$category' },
            count: { $sum: 1 },
          },
        },
        { $sort: { '_id.financialYear': -1, '_id.category': 1 } },
      ]),
    ]);

    res.json({
      documents: docs.map((d) => serializeDocument(d as unknown as Record<string, unknown>)),
      folders: folderAgg.map((f) => ({
        financialYear: f._id.financialYear,
        category: f._id.category,
        count: f.count,
      })),
      pagination: {
        page: query.page,
        limit: query.limit,
        total,
        totalPages: Math.ceil(total / query.limit),
      },
    });
  } catch (err) {
    next(err);
  }
});

documentsRouter.get(
  '/:documentId',
  validate({ params: docIdParam }),
  (req, res, next) => {
    if (req.auth?.role === 'CLIENT') {
      next();
      return;
    }
    requirePermission('documents.view')(req, res, next);
  },
  async (req, res, next) => {
    try {
      const doc = await DocumentRecord.findOne({
        _id: new mongoose.Types.ObjectId(req.params.documentId),
        office_id: req.auth!.officeId,
      }).lean();

      if (!doc) {
        throw new NotFoundError('Document not found');
      }

      if (req.auth!.role === 'CLIENT') {
        if (!req.auth!.clientId?.equals(doc.clientId) || !doc.clientVisible || doc.status === 'DELETED') {
          throw new ForbiddenError('Access denied to document');
        }
      }

      await verifyClientAccessForId(req, String(doc.clientId));
      res.json({ document: serializeDocument(doc as unknown as Record<string, unknown>) });
    } catch (err) {
      next(err);
    }
  },
);

documentsRouter.get(
  '/:documentId/versions',
  validate({ params: docIdParam }),
  (req, res, next) => {
    if (req.auth?.role === 'CLIENT') {
      next();
      return;
    }
    requirePermission('documents.view')(req, res, next);
  },
  async (req, res, next) => {
    try {
      const doc = await DocumentRecord.findOne({
        _id: new mongoose.Types.ObjectId(req.params.documentId),
        office_id: req.auth!.officeId,
      });

      if (!doc) {
        throw new NotFoundError('Document not found');
      }
      if (req.auth!.role === 'CLIENT' && (!req.auth!.clientId?.equals(doc.clientId) || !doc.clientVisible)) {
        throw new ForbiddenError('Access denied');
      }

      await verifyClientAccessForId(req, String(doc.clientId));

      const versions = await DocumentRecord.find({
        office_id: req.auth!.officeId,
        clientId: doc.clientId,
        documentGroupId: doc.documentGroupId,
        ...(req.auth!.role === 'CLIENT' ? { clientVisible: true, status: { $ne: 'DELETED' } } : {}),
      })
        .sort({ version: -1 })
        .lean();

      res.json({
        versions: versions.map((v) => serializeDocument(v as unknown as Record<string, unknown>)),
      });
    } catch (err) {
      next(err);
    }
  },
);

documentsRouter.get(
  '/:documentId/download',
  validate({ params: docIdParam }),
  (req, res, next) => {
    if (req.auth?.role === 'CLIENT') {
      next();
      return;
    }
    requirePermission('documents.download')(req, res, next);
  },
  async (req, res, next) => {
    try {
      const doc = await DocumentRecord.findOne({
        _id: new mongoose.Types.ObjectId(req.params.documentId),
        office_id: req.auth!.officeId,
        status: { $ne: 'DELETED' },
      });

      if (!doc) {
        throw new NotFoundError('Document not found');
      }

      if (req.auth!.role === 'CLIENT') {
        if (
          !req.auth!.clientId?.equals(doc.clientId) ||
          !doc.clientVisible ||
          doc.status === 'ARCHIVED'
        ) {
          throw new ForbiddenError('Cannot download this document');
        }
      }

      await verifyClientAccessForId(req, String(doc.clientId));

      doc.history.push({
        action: 'DOWNLOADED',
        actorUserId: req.auth!.userId,
        actorRole: req.auth!.role!,
        timestamp: new Date(),
      });
      await doc.save();

      await recordAuditLog({
        officeId: req.auth!.officeId,
        actorUserId: req.auth!.userId,
        actorRole: req.auth!.role,
        action: 'DOCUMENT_DOWNLOADED',
        targetType: 'Document',
        targetId: String(doc._id),
        ipAddress: req.ip,
      });

      res.setHeader('Content-Type', doc.mimeType || 'application/octet-stream');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="${encodeURIComponent(doc.originalFileName)}"`,
      );
      res.setHeader('Cache-Control', 'no-store');

      const stream = createPrivateReadStream(doc.storageKey);
      stream.on('error', next);
      stream.pipe(res);
    } catch (err) {
      next(err);
    }
  },
);

documentsRouter.post(
  '/:documentId/archive',
  validate({ params: docIdParam }),
  requirePermission('documents.delete'),
  async (req, res, next) => {
    try {
      const doc = await DocumentRecord.findOne({
        _id: new mongoose.Types.ObjectId(req.params.documentId),
        office_id: req.auth!.officeId,
        status: { $ne: 'DELETED' },
      });
      if (!doc) throw new NotFoundError('Document not found');

      await verifyClientAccessForId(req, String(doc.clientId));

      doc.status = 'ARCHIVED';
      doc.archivedAt = new Date();
      doc.archivedByUserId = req.auth!.userId;
      doc.history.push({
        action: 'ARCHIVED',
        actorUserId: req.auth!.userId,
        actorRole: req.auth!.role!,
        timestamp: new Date(),
      });
      await doc.save();

      await recordAuditLog({
        officeId: req.auth!.officeId,
        actorUserId: req.auth!.userId,
        actorRole: req.auth!.role,
        action: 'DOCUMENT_ARCHIVED',
        targetType: 'Document',
        targetId: String(doc._id),
        ipAddress: req.ip,
      });

      res.json({ document: serializeDocument(doc.toObject() as unknown as Record<string, unknown>) });
    } catch (err) {
      next(err);
    }
  },
);

documentsRouter.post(
  '/:documentId/restore',
  validate({ params: docIdParam }),
  requirePermission('documents.delete'),
  async (req, res, next) => {
    try {
      const doc = await DocumentRecord.findOne({
        _id: new mongoose.Types.ObjectId(req.params.documentId),
        office_id: req.auth!.officeId,
        status: 'ARCHIVED',
      });
      if (!doc) throw new NotFoundError('Archived document not found');

      await verifyClientAccessForId(req, String(doc.clientId));

      doc.status = 'UPLOADED';
      doc.archivedAt = undefined;
      doc.archivedByUserId = undefined;
      doc.history.push({
        action: 'RESTORED',
        actorUserId: req.auth!.userId,
        actorRole: req.auth!.role!,
        timestamp: new Date(),
      });
      await doc.save();

      await recordAuditLog({
        officeId: req.auth!.officeId,
        actorUserId: req.auth!.userId,
        actorRole: req.auth!.role,
        action: 'DOCUMENT_RESTORED',
        targetType: 'Document',
        targetId: String(doc._id),
        ipAddress: req.ip,
      });

      res.json({ document: serializeDocument(doc.toObject() as unknown as Record<string, unknown>) });
    } catch (err) {
      next(err);
    }
  },
);

documentsRouter.delete(
  '/:documentId',
  validate({ params: docIdParam, body: deleteBodySchema.optional() }),
  requirePermission('documents.delete'),
  async (req, res, next) => {
    try {
      const doc = await DocumentRecord.findOne({
        _id: new mongoose.Types.ObjectId(req.params.documentId),
        office_id: req.auth!.officeId,
        status: { $ne: 'DELETED' },
      });
      if (!doc) throw new NotFoundError('Document not found');

      await verifyClientAccessForId(req, String(doc.clientId));

      const reason = (req.body as { reason?: string } | undefined)?.reason;
      doc.status = 'DELETED';
      doc.deletedAt = new Date();
      doc.deletedByUserId = req.auth!.userId;
      doc.deletionReason = reason;
      doc.history.push({
        action: 'DELETED',
        actorUserId: req.auth!.userId,
        actorRole: req.auth!.role!,
        timestamp: new Date(),
        details: reason,
      });
      await doc.save();

      await recordAuditLog({
        officeId: req.auth!.officeId,
        actorUserId: req.auth!.userId,
        actorRole: req.auth!.role,
        action: 'DOCUMENT_DELETED',
        targetType: 'Document',
        targetId: String(doc._id),
        details: { reason },
        ipAddress: req.ip,
      });

      res.json({
        message: 'Document marked deleted with preserved audit history',
        document: serializeDocument(doc.toObject() as unknown as Record<string, unknown>),
      });
    } catch (err) {
      next(err);
    }
  },
);
