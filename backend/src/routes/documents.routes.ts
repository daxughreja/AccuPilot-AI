import path from 'node:path';
import { Router } from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import { env } from '../config/env.js';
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

const ALLOWED_MIME_BY_EXT: Record<string, string[]> = {
  pdf: ['application/pdf'],
  xlsx: ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'application/octet-stream'],
  xls: ['application/vnd.ms-excel', 'application/octet-stream'],
  csv: ['text/csv', 'application/csv', 'text/plain', 'application/vnd.ms-excel'],
  jpg: ['image/jpeg'],
  jpeg: ['image/jpeg'],
  png: ['image/png'],
};

function hasValidMagicBytes(ext: string, buf: Buffer): boolean {
  if (ext === 'pdf') {
    return buf.subarray(0, 5).toString('ascii') === '%PDF-';
  }
  if (ext === 'png') {
    return (
      buf.length >= 8 &&
      buf[0] === 0x89 &&
      buf[1] === 0x50 &&
      buf[2] === 0x4e &&
      buf[3] === 0x47 &&
      buf[4] === 0x0d &&
      buf[5] === 0x0a &&
      buf[6] === 0x1a &&
      buf[7] === 0x0a
    );
  }
  if (ext === 'jpg' || ext === 'jpeg') {
    return buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  }
  if (ext === 'xlsx') {
    // ZIP container header (PK\x03\x04)
    return buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04;
  }
  if (ext === 'xls') {
    // OLE2 Compound File header
    return (
      buf.length >= 8 &&
      buf[0] === 0xd0 &&
      buf[1] === 0xcf &&
      buf[2] === 0x11 &&
      buf[3] === 0xe0 &&
      buf[4] === 0xa1 &&
      buf[5] === 0xb1 &&
      buf[6] === 0x1a &&
      buf[7] === 0xe1
    );
  }
  if (ext === 'csv') {
    // Reject null bytes / obvious binary files disguised as CSV
    const sample = buf.subarray(0, Math.min(buf.length, 4096));
    return !sample.includes(0x00);
  }
  return false;
}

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
      const safeFileName = path.basename(req.body.fileName).trim();
      const ext = safeFileName.split('.').pop()?.toLowerCase() || '';
      const allowedMimes = ALLOWED_MIME_BY_EXT[ext];
      if (!allowedMimes) {
        res.status(400).json({
          error: { code: 'INVALID_FILE_TYPE', message: 'Unsupported file format' },
        });
        return;
      }

      if (!allowedMimes.includes(req.body.mimeType.toLowerCase())) {
        res.status(400).json({
          error: { code: 'INVALID_MIME_TYPE', message: 'File MIME type does not match extension' },
        });
        return;
      }

      const buffer = Buffer.from(req.body.contentBase64, 'base64');
      const maxBytes = env.MAX_FILE_SIZE_MB * 1024 * 1024;
      if (buffer.length === 0 || buffer.length > maxBytes) {
        res.status(400).json({
          error: {
            code: buffer.length === 0 ? 'EMPTY_FILE' : 'FILE_TOO_LARGE',
            message:
              buffer.length === 0
                ? 'Uploaded file is empty'
                : `File exceeds ${env.MAX_FILE_SIZE_MB} MB limit`,
          },
        });
        return;
      }

      if (!hasValidMagicBytes(ext, buffer)) {
        res.status(400).json({
          error: {
            code: 'INVALID_FILE_SIGNATURE',
            message: 'File contents do not match the declared file extension',
          },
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
        originalFileName: safeFileName,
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
