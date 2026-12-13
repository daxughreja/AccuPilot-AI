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
import { DocumentRecord } from '../models/index.js';
import { recordAuditLog } from '../services/auditLogService.js';
import { ForbiddenError, NotFoundError } from '../utils/errors.js';
import { readPrivateFile, savePrivateFile } from '../utils/storage.js';

export const documentsRouter = Router();

documentsRouter.use(authenticate, requireOfficeMember);

const ALLOWED_EXTENSIONS = new Set(['pdf', 'xlsx', 'xls', 'csv', 'jpg', 'jpeg', 'png']);

const uploadJsonSchema = z
  .object({
    clientId: z.string().refine((v) => mongoose.isValidObjectId(v), 'Invalid clientId'),
    fileName: z.string().min(1).max(255),
    mimeType: z.string().min(3).max(120),
    category: z.string().max(80).default('GENERAL'),
    financialYear: z.string().max(20).default('2025-26'),
    contentBase64: z.string().min(1),
  })
  .strict();

const docIdParam = z.object({
  documentId: z.string().refine((v) => mongoose.isValidObjectId(v), 'Invalid documentId'),
});

documentsRouter.post(
  '/upload',
  validate({ body: uploadJsonSchema }),
  (req, res, next) => {
    if (req.auth?.role === 'CLIENT') {
      next();
      return;
    }
    requirePermission('documents.upload')(req, res, next);
  },
  async (req, res, next) => {
    try {
      await verifyClientAccessForId(req, req.body.clientId);
      const ext = req.body.fileName.split('.').pop()?.toLowerCase() || '';
      if (!ALLOWED_EXTENSIONS.has(ext)) {
        res.status(400).json({
          error: { code: 'INVALID_FILE_TYPE', message: 'Unsupported file format' },
        });
        return;
      }

      const buffer = Buffer.from(req.body.contentBase64, 'base64');
      if (buffer.length === 0) {
        res.status(400).json({
          error: { code: 'EMPTY_FILE', message: 'Uploaded file is empty' },
        });
        return;
      }

      const { storageKey, sha256 } = await savePrivateFile({
        officeId: String(req.auth!.officeId),
        clientId: req.body.clientId,
        extension: ext,
        buffer,
      });

      const doc = await DocumentRecord.create({
        office_id: req.auth!.officeId,
        clientId: new mongoose.Types.ObjectId(req.body.clientId),
        financialYear: req.body.financialYear,
        category: req.body.category,
        originalFileName: req.body.fileName,
        mimeType: req.body.mimeType,
        sizeBytes: buffer.length,
        storageKey,
        sha256,
        uploadedByUserId: req.auth!.userId,
      });

      await recordAuditLog({
        officeId: req.auth!.officeId,
        actorUserId: req.auth!.userId,
        actorRole: req.auth!.role,
        action: 'DOCUMENT_UPLOADED',
        targetType: 'Document',
        targetId: String(doc._id),
        ipAddress: req.ip,
      });

      res.status(201).json({
        document: {
          id: String(doc._id),
          clientId: String(doc.clientId),
          originalFileName: doc.originalFileName,
          category: doc.category,
          financialYear: doc.financialYear,
          sizeBytes: doc.sizeBytes,
          version: doc.version,
          status: doc.status,
        },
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
        status: { $ne: 'ARCHIVED' },
      });

      if (!doc) {
        throw new NotFoundError('Document not found');
      }

      if (req.auth!.role === 'CLIENT') {
        if (!req.auth!.clientId?.equals(doc.clientId) || !doc.clientVisible) {
          throw new ForbiddenError('Cannot download another client document');
        }
      }

      await verifyClientAccessForId(req, String(doc.clientId));

      const fileBytes = await readPrivateFile(doc.storageKey);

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
      res.send(fileBytes);
    } catch (err) {
      next(err);
    }
  },
);
