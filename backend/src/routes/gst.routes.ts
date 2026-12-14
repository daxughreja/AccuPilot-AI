import crypto from 'node:crypto';
import fsSync from 'node:fs';
import { Router } from 'express';
import mongoose from 'mongoose';
import multer from 'multer';
import { z } from 'zod';
import { env } from '../config/env.js';
import {
  authenticate,
  requireOfficeMember,
  requireOwner,
  requirePermission,
  verifyClientAccessForId,
} from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import {
  DocumentRecord,
  EmployeeAssignment,
  GstRecord,
  type IGstInvoiceRow,
  type IGstMismatchDetail,
} from '../models/index.js';
import { runPurchaseSalesGstReconciliation } from '../services/auditEngineService.js';
import { recordAuditLog } from '../services/auditLogService.js';
import { requireWritableSubscriptionMiddleware } from '../services/subscriptionService.js';
import { buildExcelWorkbookBuffer, buildPdfReportBuffer } from '../services/exportService.js';
import {
  mapRowsToGstInvoices,
  storeImmutableImportFileAndParse,
} from '../services/tabularImportService.js';
import { AppError, ForbiddenError, NotFoundError } from '../utils/errors.js';
import { cleanupFiles, getStagingStorageRoot } from '../utils/storage.js';

export const gstRouter = Router();

gstRouter.use(authenticate, requireOfficeMember, requireWritableSubscriptionMiddleware);

const GSTIN_REGEX = /^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;

const uploadStorage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    const dir = getStagingStorageRoot();
    fsSync.mkdirSync(dir, { recursive: true });
    cb(null, dir);
  },
  filename: (_req, _file, cb) => {
    cb(null, `${crypto.randomUUID()}.part`);
  },
});

function getGstUploadMiddleware() {
  return multer({
    storage: uploadStorage,
    limits: { fileSize: env.MAX_FILE_SIZE_MB * 1024 * 1024, files: 2 },
  }).fields([
    { name: 'booksFile', maxCount: 1 },
    { name: 'gstFile', maxCount: 1 },
  ]);
}

function requireGstAccess(req: Parameters<typeof verifyClientAccessForId>[0], mode: 'view' | 'edit') {
  if (req.auth?.role === 'CA_OWNER') return;
  if (req.auth?.role !== 'EMPLOYEE') throw new ForbiddenError('Office staff privileges required');
  const p = req.auth.permissions;
  if (mode === 'view') {
    if (!p.includes('audit.view') && !p.includes('reports.view')) {
      throw new ForbiddenError('Missing audit.view or reports.view permission');
    }
  } else if (!p.includes('audit.review') && !p.includes('documents.upload')) {
    throw new ForbiddenError('Missing audit.review or documents.upload permission');
  }
}

const invoiceRowSchema = z.object({
  invoiceNumber: z.string().min(1),
  invoiceDate: z.string().min(4),
  gstin: z.string().optional(),
  partyName: z.string().min(1),
  taxableValue: z.number(),
  cgst: z.number().default(0),
  sgst: z.number().default(0),
  igst: z.number().default(0),
  totalAmount: z.number(),
  sourceDocument: z.string().default('Manual / API Import'),
  sourceReference: z.string().optional(),
});

const reconcileJsonSchema = z
  .object({
    clientId: z.string().refine((v) => mongoose.isValidObjectId(v), 'Invalid clientId'),
    financialYear: z.string().min(4).max(20).default('2025-26'),
    period: z.string().min(2).max(40).default('FY 2025-26'),
    title: z.string().min(2).max(200),
    recordType: z
      .enum(['SALES_REGISTER', 'PURCHASE_REGISTER', 'GSTR_1', 'GSTR_2B', 'RECONCILIATION'])
      .default('RECONCILIATION'),
    booksInvoices: z.array(invoiceRowSchema).default([]),
    gstInvoices: z.array(invoiceRowSchema).default([]),
  })
  .strict();

const recordIdParam = z.object({
  recordId: z.string().refine((v) => mongoose.isValidObjectId(v), 'Invalid recordId'),
});

const reviewSchema = z
  .object({
    status: z.enum(['DRAFT', 'UNDER_REVIEW']),
    reviewNote: z.string().max(1500).optional(),
  })
  .strict();

const approveSchema = z
  .object({
    reviewNote: z.string().max(1500).optional(),
  })
  .strict();

function analyzeGstRows(
  booksInvoices: IGstInvoiceRow[],
  gstInvoices: IGstInvoiceRow[],
): IGstMismatchDetail[] {
  const mismatches: IGstMismatchDetail[] = [];
  const seenBooks = new Set<string>();
  const gstMap = new Map<string, IGstInvoiceRow>();

  for (const g of gstInvoices) {
    const key = `${g.invoiceNumber.trim().toUpperCase()}|${(g.gstin || '').trim().toUpperCase()}`;
    gstMap.set(key, g);
  }

  const matchedGstKeys = new Set<string>();

  for (const inv of booksInvoices) {
    const key = `${inv.invoiceNumber.trim().toUpperCase()}|${(inv.gstin || '').trim().toUpperCase()}`;
    if (seenBooks.has(key)) {
      mismatches.push({
        type: 'DUPLICATE_INVOICE',
        severity: 'HIGH',
        invoiceNumber: inv.invoiceNumber,
        explanation: `Duplicate invoice ${inv.invoiceNumber} in books register.`,
        sourceDocument: inv.sourceDocument,
        sourceReference: inv.sourceReference,
        amountImpact: inv.totalAmount,
      });
    } else {
      seenBooks.add(key);
    }

    if (inv.gstin && !GSTIN_REGEX.test(inv.gstin.trim().toUpperCase())) {
      mismatches.push({
        type: 'INVALID_GSTIN',
        severity: 'MEDIUM',
        invoiceNumber: inv.invoiceNumber,
        explanation: `GSTIN "${inv.gstin}" fails 15-character statutory format check.`,
        sourceDocument: inv.sourceDocument,
        sourceReference: inv.sourceReference,
      });
    }

    const taxSum = (inv.cgst || 0) + (inv.sgst || 0) + (inv.igst || 0);
    const expectedTotal = Math.round((inv.taxableValue + taxSum) * 100) / 100;
    const calcDiff = Math.round((inv.totalAmount - expectedTotal) * 100) / 100;
    if (Math.abs(calcDiff) > 1.0) {
      mismatches.push({
        type: 'CALCULATION_MISMATCH',
        severity: Math.abs(calcDiff) >= 1000 ? 'HIGH' : 'MEDIUM',
        invoiceNumber: inv.invoiceNumber,
        explanation: `Taxable (${inv.taxableValue}) + GST (${taxSum}) = ${expectedTotal}, recorded total ${inv.totalAmount}.`,
        sourceDocument: inv.sourceDocument,
        sourceReference: inv.sourceReference,
        amountImpact: Math.abs(calcDiff),
      });
    }

    if (gstInvoices.length > 0) {
      const gstMatch = gstMap.get(key);
      if (!gstMatch) {
        mismatches.push({
          type: 'MISSING_IN_GST',
          severity: inv.totalAmount >= 20000 ? 'HIGH' : 'MEDIUM',
          invoiceNumber: inv.invoiceNumber,
          explanation: `Invoice ${inv.invoiceNumber} (${inv.totalAmount}) present in books but missing from imported GST data.`,
          sourceDocument: inv.sourceDocument,
          sourceReference: inv.sourceReference,
          amountImpact: inv.totalAmount,
        });
      } else {
        matchedGstKeys.add(key);
        const totalDiff = Math.round((inv.totalAmount - gstMatch.totalAmount) * 100) / 100;
        if (Math.abs(totalDiff) > 1.0) {
          mismatches.push({
            type: 'AMOUNT_MISMATCH',
            severity: Math.abs(totalDiff) >= 5000 ? 'CRITICAL' : 'HIGH',
            invoiceNumber: inv.invoiceNumber,
            explanation: `Books total ${inv.totalAmount} differs from imported GST total ${gstMatch.totalAmount}.`,
            sourceDocument: inv.sourceDocument,
            sourceReference: inv.sourceReference,
            amountImpact: Math.abs(totalDiff),
          });
        }
      }
    }
  }

  for (const [k, g] of gstMap.entries()) {
    if (!matchedGstKeys.has(k)) {
      mismatches.push({
        type: 'MISSING_IN_BOOKS',
        severity: g.totalAmount >= 20000 ? 'HIGH' : 'MEDIUM',
        invoiceNumber: g.invoiceNumber,
        explanation: `Invoice ${g.invoiceNumber} (${g.totalAmount}) present in GST data but missing in books.`,
        sourceDocument: g.sourceDocument,
        sourceReference: g.sourceReference,
        amountImpact: g.totalAmount,
      });
    }
  }

  return mismatches;
}

async function detectMissingGstDocuments(
  officeId: mongoose.Types.ObjectId,
  clientId: mongoose.Types.ObjectId,
  financialYear: string,
) {
  const docs = await DocumentRecord.find({
    office_id: officeId,
    clientId,
    financialYear,
    status: { $nin: ['ARCHIVED', 'DELETED'] },
    isLatestVersion: true,
  })
    .select('category')
    .lean();
  const cats = new Set(docs.map((d) => d.category.toUpperCase()));
  const expected = ['SALES_REGISTER', 'PURCHASE_REGISTER', 'GST_RECORDS'];
  return expected.filter((c) => !cats.has(c));
}

function summarizeGstInvoices(books: IGstInvoiceRow[], gst: IGstInvoiceRow[], mismatchCount: number) {
  return {
    booksCount: books.length,
    gstCount: gst.length,
    totalBooksTaxable: Math.round(books.reduce((s, r) => s + r.taxableValue, 0) * 100) / 100,
    totalBooksTax: Math.round(books.reduce((s, r) => s + r.cgst + r.sgst + r.igst, 0) * 100) / 100,
    totalGstTaxable: Math.round(gst.reduce((s, r) => s + r.taxableValue, 0) * 100) / 100,
    totalGstTax: Math.round(gst.reduce((s, r) => s + r.cgst + r.sgst + r.igst, 0) * 100) / 100,
    mismatchCount,
  };
}

gstRouter.get('/records', async (req, res, next) => {
  try {
    requireGstAccess(req, 'view');
    const filter: Record<string, unknown> = { office_id: req.auth!.officeId };
    const clientIdQ = typeof req.query.clientId === 'string' ? req.query.clientId : undefined;
    const fyQ = typeof req.query.financialYear === 'string' ? req.query.financialYear : undefined;
    const statusQ = typeof req.query.status === 'string' ? req.query.status : undefined;

    if (fyQ) filter.financialYear = fyQ;
    if (statusQ) filter.status = statusQ;

    if (req.auth!.role === 'EMPLOYEE') {
      const assignments = await EmployeeAssignment.find({
        office_id: req.auth!.officeId,
        employeeUserId: req.auth!.userId,
        isActive: true,
      }).select('clientId');
      const allowedIds = assignments.map((a) => a.clientId);
      if (clientIdQ) {
        if (!mongoose.isValidObjectId(clientIdQ)) throw new NotFoundError('Client not found');
        const cid = new mongoose.Types.ObjectId(clientIdQ);
        if (!allowedIds.some((id) => id.equals(cid))) {
          throw new ForbiddenError('You are not assigned to this client');
        }
        filter.clientId = cid;
      } else {
        filter.clientId = { $in: allowedIds };
      }
    } else if (clientIdQ && mongoose.isValidObjectId(clientIdQ)) {
      filter.clientId = new mongoose.Types.ObjectId(clientIdQ);
    }

    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 20));
    const [records, total] = await Promise.all([
      GstRecord.find(filter)
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      GstRecord.countDocuments(filter),
    ]);

    res.json({
      records: records.map((r) => ({
        id: String(r._id),
        clientId: String(r.clientId),
        financialYear: r.financialYear,
        period: r.period,
        recordType: r.recordType,
        title: r.title,
        portalIntegrationStatus: r.portalIntegrationStatus,
        summary: r.summary,
        missingDocuments: r.missingDocuments,
        status: r.status,
        createdAt: r.createdAt,
      })),
      pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
    });
  } catch (err) {
    next(err);
  }
});

gstRouter.post(
  '/import',
  (req, res, next) => {
    try {
      requireGstAccess(req, 'edit');
      next();
    } catch (err) {
      next(err);
    }
  },
  (req, res, next) => {
    getGstUploadMiddleware()(req, res, (err) => {
      if (err) next(err);
      else next();
    });
  },
  async (req, res, next) => {
    const files = (req.files as Record<string, Express.Multer.File[]> | undefined) || {};
    const booksFile = files.booksFile?.[0];
    const gstFile = files.gstFile?.[0];
    const staged = [booksFile?.path, gstFile?.path];

    try {
      if (!booksFile && !gstFile) {
        throw new AppError('Attach at least one CSV or XLSX file (booksFile or gstFile)', 400, 'NO_FILES');
      }

      const clientId = String(req.body.clientId || '');
      const financialYear = String(req.body.financialYear || '2025-26');
      const period = String(req.body.period || `FY ${financialYear}`);
      const title = String(req.body.title || `GST Import (${period})`).trim();
      const recordType = (req.body.recordType || 'RECONCILIATION') as
        | 'SALES_REGISTER'
        | 'PURCHASE_REGISTER'
        | 'GSTR_1'
        | 'GSTR_2B'
        | 'RECONCILIATION';

      await verifyClientAccessForId(req, clientId);
      const clientObjId = new mongoose.Types.ObjectId(clientId);

      const sourceDocumentIds: mongoose.Types.ObjectId[] = [];
      let booksInvoices: IGstInvoiceRow[] = [];
      let gstInvoices: IGstInvoiceRow[] = [];

      if (booksFile) {
        const parsed = await storeImmutableImportFileAndParse({
          file: booksFile,
          officeId: req.auth!.officeId!,
          clientId: clientObjId,
          userId: req.auth!.userId,
          userRole: req.auth!.role!,
          financialYear,
          category: recordType === 'SALES_REGISTER' ? 'SALES_REGISTER' : 'PURCHASE_REGISTER',
        });
        sourceDocumentIds.push(parsed.documentId);
        booksInvoices = mapRowsToGstInvoices(parsed.rows, parsed.fileName);
      }

      if (gstFile) {
        const parsed = await storeImmutableImportFileAndParse({
          file: gstFile,
          officeId: req.auth!.officeId!,
          clientId: clientObjId,
          userId: req.auth!.userId,
          userRole: req.auth!.role!,
          financialYear,
          category: 'GST_RECORDS',
        });
        sourceDocumentIds.push(parsed.documentId);
        gstInvoices = mapRowsToGstInvoices(parsed.rows, parsed.fileName);
      }

      const mismatches = analyzeGstRows(booksInvoices, gstInvoices);
      const missingDocuments = await detectMissingGstDocuments(
        req.auth!.officeId!,
        clientObjId,
        financialYear,
      );

      let reconciliationJobId: mongoose.Types.ObjectId | undefined;
      if (booksInvoices.length > 0 && gstInvoices.length > 0) {
        const recon = await runPurchaseSalesGstReconciliation({
          officeId: req.auth!.officeId!,
          clientId: clientObjId,
          financialYear,
          userId: req.auth!.userId,
          booksInvoices,
          gstInvoices,
        });
        reconciliationJobId = recon.job._id as mongoose.Types.ObjectId;
      }

      const record = await GstRecord.create({
        office_id: req.auth!.officeId,
        clientId: clientObjId,
        financialYear,
        period,
        recordType,
        title,
        sourceDocumentIds,
        booksInvoices,
        gstInvoices,
        reconciliationJobId,
        mismatches,
        missingDocuments,
        summary: summarizeGstInvoices(booksInvoices, gstInvoices, mismatches.length),
        createdByUserId: req.auth!.userId,
      });

      await recordAuditLog({
        officeId: req.auth!.officeId,
        actorUserId: req.auth!.userId,
        actorRole: req.auth!.role,
        action: 'GST_DATA_IMPORTED',
        targetType: 'GstRecord',
        targetId: String(record._id),
        ipAddress: req.ip,
      });

      res.status(201).json({ record });
    } catch (err) {
      await cleanupFiles(staged);
      next(err);
    }
  },
);

gstRouter.post(
  '/reconcile',
  validate({ body: reconcileJsonSchema }),
  async (req, res, next) => {
    try {
      requireGstAccess(req, 'edit');
      await verifyClientAccessForId(req, req.body.clientId);
      const clientObjId = new mongoose.Types.ObjectId(req.body.clientId);

      const booksInvoices = req.body.booksInvoices as IGstInvoiceRow[];
      const gstInvoices = req.body.gstInvoices as IGstInvoiceRow[];
      const mismatches = analyzeGstRows(booksInvoices, gstInvoices);
      const missingDocuments = await detectMissingGstDocuments(
        req.auth!.officeId!,
        clientObjId,
        req.body.financialYear,
      );

      const recon = await runPurchaseSalesGstReconciliation({
        officeId: req.auth!.officeId!,
        clientId: clientObjId,
        financialYear: req.body.financialYear,
        userId: req.auth!.userId,
        booksInvoices,
        gstInvoices,
      });

      const record = await GstRecord.create({
        office_id: req.auth!.officeId,
        clientId: clientObjId,
        financialYear: req.body.financialYear,
        period: req.body.period,
        recordType: req.body.recordType,
        title: req.body.title,
        booksInvoices,
        gstInvoices,
        reconciliationJobId: recon.job._id,
        mismatches,
        missingDocuments,
        summary: summarizeGstInvoices(booksInvoices, gstInvoices, mismatches.length),
        createdByUserId: req.auth!.userId,
      });

      await recordAuditLog({
        officeId: req.auth!.officeId,
        actorUserId: req.auth!.userId,
        actorRole: req.auth!.role,
        action: 'GST_RECONCILIATION_RUN',
        targetType: 'GstRecord',
        targetId: String(record._id),
        ipAddress: req.ip,
      });

      res.status(201).json({ record });
    } catch (err) {
      next(err);
    }
  },
);

gstRouter.get('/records/:recordId', validate({ params: recordIdParam }), async (req, res, next) => {
  try {
    requireGstAccess(req, 'view');
    const record = await GstRecord.findOne({
      _id: new mongoose.Types.ObjectId(req.params.recordId),
      office_id: req.auth!.officeId,
    }).lean();
    if (!record) throw new NotFoundError('GST record not found');
    await verifyClientAccessForId(req, String(record.clientId));
    res.json({ record });
  } catch (err) {
    next(err);
  }
});

gstRouter.patch(
  '/records/:recordId/review',
  validate({ params: recordIdParam, body: reviewSchema }),
  async (req, res, next) => {
    try {
      requireGstAccess(req, 'edit');
      const record = await GstRecord.findOne({
        _id: new mongoose.Types.ObjectId(req.params.recordId),
        office_id: req.auth!.officeId,
      });
      if (!record) throw new NotFoundError('GST record not found');
      await verifyClientAccessForId(req, String(record.clientId));

      record.status = req.body.status;
      if (req.body.reviewNote !== undefined) record.reviewNote = req.body.reviewNote;
      record.reviewedByUserId = req.auth!.userId;
      record.reviewedAt = new Date();
      await record.save();

      await recordAuditLog({
        officeId: req.auth!.officeId,
        actorUserId: req.auth!.userId,
        actorRole: req.auth!.role,
        action: 'GST_RECORD_REVIEWED',
        targetType: 'GstRecord',
        targetId: String(record._id),
        ipAddress: req.ip,
      });

      res.json({ record });
    } catch (err) {
      next(err);
    }
  },
);

gstRouter.post(
  '/records/:recordId/approve',
  requireOwner,
  validate({ params: recordIdParam, body: approveSchema }),
  async (req, res, next) => {
    try {
      const record = await GstRecord.findOne({
        _id: new mongoose.Types.ObjectId(req.params.recordId),
        office_id: req.auth!.officeId,
      });
      if (!record) throw new NotFoundError('GST record not found');
      await verifyClientAccessForId(req, String(record.clientId));

      record.status = 'CA_APPROVED';
      if (req.body.reviewNote !== undefined) record.reviewNote = req.body.reviewNote;
      record.approvedByCaUserId = req.auth!.userId;
      record.approvedAt = new Date();
      await record.save();

      await recordAuditLog({
        officeId: req.auth!.officeId,
        actorUserId: req.auth!.userId,
        actorRole: req.auth!.role,
        action: 'GST_RECORD_CA_APPROVED',
        targetType: 'GstRecord',
        targetId: String(record._id),
        ipAddress: req.ip,
      });

      res.json({ record });
    } catch (err) {
      next(err);
    }
  },
);

gstRouter.get(
  '/records/:recordId/export',
  validate({ params: recordIdParam }),
  (req, res, next) => {
    if (req.auth?.role === 'CA_OWNER') {
      next();
      return;
    }
    requirePermission('reports.export')(req, res, next);
  },
  async (req, res, next) => {
    try {
      const record = await GstRecord.findOne({
        _id: new mongoose.Types.ObjectId(req.params.recordId),
        office_id: req.auth!.officeId,
      }).lean();
      if (!record) throw new NotFoundError('GST record not found');
      await verifyClientAccessForId(req, String(record.clientId));

      const format = req.query.format === 'pdf' ? 'pdf' : 'xlsx';
      if (format === 'pdf') {
        const buf = await buildPdfReportBuffer({
          title: `GST Reconciliation Report — ${record.title}`,
          subtitle: `FY ${record.financialYear} | Period: ${record.period} | Status: ${record.status}`,
          sections: [
            {
              heading: 'Summary',
              lines: [
                `Books Invoices: ${record.summary.booksCount} (Taxable: ${record.summary.totalBooksTaxable}, Tax: ${record.summary.totalBooksTax})`,
                `GST Records: ${record.summary.gstCount} (Taxable: ${record.summary.totalGstTaxable}, Tax: ${record.summary.totalGstTax})`,
                `Mismatches Flagged: ${record.summary.mismatchCount}`,
              ],
            },
            {
              heading: 'Mismatches & Explanations',
              lines: record.mismatches.map(
                (m) =>
                  `[${m.severity}] ${m.type} (${m.invoiceNumber}): ${m.explanation} [Ref: ${m.sourceDocument}${m.sourceReference ? ` ${m.sourceReference}` : ''}]`,
              ),
            },
            {
              heading: 'Missing Documents',
              lines: record.missingDocuments,
            },
          ],
          disclaimer:
            'Prepared from imported client registers and GST records. Does not represent live GSTN portal verification or filing.',
        });
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', `attachment; filename="gst-report-${record._id}.pdf"`);
        res.send(buf);
      } else {
        const buf = await buildExcelWorkbookBuffer([
          {
            name: 'GST Summary',
            columns: [
              { header: 'Metric', key: 'metric', width: 32 },
              { header: 'Value', key: 'value', width: 40 },
            ],
            rows: [
              { metric: 'Title', value: record.title },
              { metric: 'Financial Year', value: record.financialYear },
              { metric: 'Status', value: record.status },
              { metric: 'Portal Status', value: record.portalIntegrationStatus },
              { metric: 'Books Invoices', value: record.summary.booksCount },
              { metric: 'GST Records', value: record.summary.gstCount },
              { metric: 'Total Mismatches', value: record.summary.mismatchCount },
            ],
          },
          {
            name: 'Mismatches',
            columns: [
              { header: 'Type', key: 'type', width: 22 },
              { header: 'Severity', key: 'severity', width: 12 },
              { header: 'Invoice #', key: 'invoiceNumber', width: 20 },
              { header: 'Explanation', key: 'explanation', width: 55 },
              { header: 'Source Document', key: 'sourceDocument', width: 26 },
              { header: 'Source Ref', key: 'sourceReference', width: 18 },
            ],
            rows: record.mismatches as unknown as Array<Record<string, unknown>>,
          },
        ]);
        res.setHeader(
          'Content-Type',
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        );
        res.setHeader('Content-Disposition', `attachment; filename="gst-report-${record._id}.xlsx"`);
        res.send(buf);
      }
    } catch (err) {
      next(err);
    }
  },
);
