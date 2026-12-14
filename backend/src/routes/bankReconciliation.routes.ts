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
  requirePermission,
  verifyClientAccessForId,
} from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import {
  DocumentExtraction,
  EmployeeAssignment,
  ReconciliationJob,
  ReconciliationResult,
} from '../models/index.js';
import {
  normalizeTabularRowsToTx,
  runBankReconciliationEngine,
  type NormalizedTx,
} from '../services/auditEngineService.js';
import { recordAuditLog } from '../services/auditLogService.js';
import { requireWritableSubscriptionMiddleware } from '../services/subscriptionService.js';
import { buildExcelWorkbookBuffer, buildPdfReportBuffer } from '../services/exportService.js';
import {
  mapRowsToNormalizedTransactions,
  storeImmutableImportFileAndParse,
} from '../services/tabularImportService.js';
import { AppError, ForbiddenError, NotFoundError } from '../utils/errors.js';
import { cleanupFiles, getStagingStorageRoot } from '../utils/storage.js';

export const bankReconciliationRouter = Router();

bankReconciliationRouter.use(authenticate, requireOfficeMember, requireWritableSubscriptionMiddleware);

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

function getReconUploadMiddleware() {
  return multer({
    storage: uploadStorage,
    limits: { fileSize: env.MAX_FILE_SIZE_MB * 1024 * 1024, files: 2 },
  }).fields([
    { name: 'bankFile', maxCount: 1 },
    { name: 'ledgerFile', maxCount: 1 },
  ]);
}

function requireReconAccess(req: Parameters<typeof verifyClientAccessForId>[0], mode: 'view' | 'edit') {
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

const jobIdParam = z.object({
  jobId: z.string().refine((v) => mongoose.isValidObjectId(v), 'Invalid jobId'),
});

const resultIdParam = z.object({
  resultId: z.string().refine((v) => mongoose.isValidObjectId(v), 'Invalid resultId'),
});

const updateResultSchema = z
  .object({
    matchStatus: z.enum(['APPROVED', 'MANUAL_MATCHED', 'MISMATCH', 'UNMATCHED_BANK', 'UNMATCHED_LEDGER']),
    note: z.string().max(500).optional(),
  })
  .strict();

bankReconciliationRouter.get('/jobs', async (req, res, next) => {
  try {
    requireReconAccess(req, 'view');
    const filter: Record<string, unknown> = {
      office_id: req.auth!.officeId,
      jobType: 'BANK_RECONCILIATION',
    };
    const clientIdQ = typeof req.query.clientId === 'string' ? req.query.clientId : undefined;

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

    const jobs = await ReconciliationJob.find(filter).sort({ createdAt: -1 }).limit(100).lean();
    res.json({
      jobs: jobs.map((j) => ({
        id: String(j._id),
        clientId: String(j.clientId),
        status: j.status,
        summary: j.summary,
        createdAt: j.createdAt,
      })),
    });
  } catch (err) {
    next(err);
  }
});

bankReconciliationRouter.post(
  '/run',
  (req, res, next) => {
    try {
      requireReconAccess(req, 'edit');
      next();
    } catch (err) {
      next(err);
    }
  },
  (req, res, next) => {
    if (req.is('multipart/form-data')) {
      getReconUploadMiddleware()(req, res, (err) => {
        if (err) next(err);
        else next();
      });
    } else {
      next();
    }
  },
  async (req, res, next) => {
    const files = (req.files as Record<string, Express.Multer.File[]> | undefined) || {};
    const bankFile = files.bankFile?.[0];
    const ledgerFile = files.ledgerFile?.[0];
    const staged = [bankFile?.path, ledgerFile?.path];

    try {
      const clientId = String(req.body.clientId || '');
      const financialYear = String(req.body.financialYear || '2025-26');
      await verifyClientAccessForId(req, clientId);
      const clientObjId = new mongoose.Types.ObjectId(clientId);

      let bankEntries: NormalizedTx[] = Array.isArray(req.body.bankEntries)
        ? req.body.bankEntries
        : [];
      let ledgerEntries: NormalizedTx[] = Array.isArray(req.body.ledgerEntries)
        ? req.body.ledgerEntries
        : [];

      if (bankFile) {
        const parsed = await storeImmutableImportFileAndParse({
          file: bankFile,
          officeId: req.auth!.officeId!,
          clientId: clientObjId,
          userId: req.auth!.userId,
          userRole: req.auth!.role!,
          financialYear,
          category: 'BANK_STATEMENTS',
        });
        bankEntries = mapRowsToNormalizedTransactions(parsed.rows, parsed.fileName);
      } else if (req.body.bankExtractionId && mongoose.isValidObjectId(req.body.bankExtractionId)) {
        const ext = await DocumentExtraction.findOne({
          _id: new mongoose.Types.ObjectId(req.body.bankExtractionId),
          office_id: req.auth!.officeId,
          clientId: clientObjId,
        }).lean();
        if (!ext) throw new NotFoundError('Bank extraction not found for this client');
        bankEntries = normalizeTabularRowsToTx(ext.tabularRows, ext.originalFileName);
      }

      if (ledgerFile) {
        const parsed = await storeImmutableImportFileAndParse({
          file: ledgerFile,
          officeId: req.auth!.officeId!,
          clientId: clientObjId,
          userId: req.auth!.userId,
          userRole: req.auth!.role!,
          financialYear,
          category: 'GENERAL_LEDGER',
        });
        ledgerEntries = mapRowsToNormalizedTransactions(parsed.rows, parsed.fileName);
      } else if (
        req.body.ledgerExtractionId &&
        mongoose.isValidObjectId(req.body.ledgerExtractionId)
      ) {
        const ext = await DocumentExtraction.findOne({
          _id: new mongoose.Types.ObjectId(req.body.ledgerExtractionId),
          office_id: req.auth!.officeId,
          clientId: clientObjId,
        }).lean();
        if (!ext) throw new NotFoundError('Ledger extraction not found for this client');
        ledgerEntries = normalizeTabularRowsToTx(ext.tabularRows, ext.originalFileName);
      }

      if (bankEntries.length === 0 && ledgerEntries.length === 0) {
        throw new AppError(
          'Provide bank/ledger CSV/XLSX files, extraction IDs, or transaction entries',
          400,
          'NO_TRANSACTIONS',
        );
      }

      const result = await runBankReconciliationEngine({
        officeId: req.auth!.officeId!,
        clientId: clientObjId,
        financialYear,
        userId: req.auth!.userId,
        bankEntries,
        ledgerEntries,
      });

      await recordAuditLog({
        officeId: req.auth!.officeId,
        actorUserId: req.auth!.userId,
        actorRole: req.auth!.role,
        action: 'STANDALONE_BANK_RECON_RUN',
        targetType: 'ReconciliationJob',
        targetId: String(result.job._id),
        ipAddress: req.ip,
      });

      res.status(201).json({
        job: {
          id: String(result.job._id),
          clientId: String(result.job.clientId),
          status: result.job.status,
          summary: result.job.summary,
        },
        resultsCount: result.resultsCount,
      });
    } catch (err) {
      await cleanupFiles(staged);
      next(err);
    }
  },
);

bankReconciliationRouter.get('/jobs/:jobId', validate({ params: jobIdParam }), async (req, res, next) => {
  try {
    requireReconAccess(req, 'view');
    const job = await ReconciliationJob.findOne({
      _id: new mongoose.Types.ObjectId(req.params.jobId),
      office_id: req.auth!.officeId,
    }).lean();
    if (!job) throw new NotFoundError('Reconciliation job not found');
    await verifyClientAccessForId(req, String(job.clientId));

    const results = await ReconciliationResult.find({
      jobId: job._id,
      office_id: req.auth!.officeId,
    }).lean();

    res.json({
      job: {
        id: String(job._id),
        clientId: String(job.clientId),
        status: job.status,
        summary: job.summary,
        createdAt: job.createdAt,
      },
      results: results.map((r) => ({
        id: String(r._id),
        matchStatus: r.matchStatus,
        leftEntry: r.leftEntry,
        rightEntry: r.rightEntry,
        amountDifference: r.amountDifference,
        dateDifferenceDays: r.dateDifferenceDays,
        confidence: r.confidence,
        explanation: r.explanation,
        reviewedAt: r.reviewedAt,
      })),
    });
  } catch (err) {
    next(err);
  }
});

bankReconciliationRouter.patch(
  '/results/:resultId',
  validate({ params: resultIdParam, body: updateResultSchema }),
  async (req, res, next) => {
    try {
      requireReconAccess(req, 'edit');
      const result = await ReconciliationResult.findOne({
        _id: new mongoose.Types.ObjectId(req.params.resultId),
        office_id: req.auth!.officeId,
      });
      if (!result) throw new NotFoundError('Reconciliation result not found');
      await verifyClientAccessForId(req, String(result.clientId));

      const prevStatus = result.matchStatus;
      result.matchStatus = req.body.matchStatus;
      result.reviewedByUserId = req.auth!.userId;
      result.reviewedAt = new Date();
      if (req.body.note) {
        result.explanation = `${result.explanation} [Review: ${req.body.note}]`;
      }
      await result.save();

      await recordAuditLog({
        officeId: req.auth!.officeId,
        actorUserId: req.auth!.userId,
        actorRole: req.auth!.role,
        action: 'BANK_RECON_ITEM_REVIEWED',
        targetType: 'ReconciliationResult',
        targetId: String(result._id),
        details: { prevStatus, newStatus: result.matchStatus },
        ipAddress: req.ip,
      });

      res.json({ result });
    } catch (err) {
      next(err);
    }
  },
);

bankReconciliationRouter.get(
  '/jobs/:jobId/export',
  validate({ params: jobIdParam }),
  (req, res, next) => {
    if (req.auth?.role === 'CA_OWNER') {
      next();
      return;
    }
    requirePermission('reports.export')(req, res, next);
  },
  async (req, res, next) => {
    try {
      const job = await ReconciliationJob.findOne({
        _id: new mongoose.Types.ObjectId(req.params.jobId),
        office_id: req.auth!.officeId,
      }).lean();
      if (!job) throw new NotFoundError('Reconciliation job not found');
      await verifyClientAccessForId(req, String(job.clientId));

      const results = await ReconciliationResult.find({
        jobId: job._id,
        office_id: req.auth!.officeId,
      }).lean();

      const format = req.query.format === 'pdf' ? 'pdf' : 'xlsx';
      if (format === 'pdf') {
        const buf = await buildPdfReportBuffer({
          title: 'Bank Reconciliation Report',
          subtitle: `Job ID: ${job._id} | Status: ${job.status}`,
          sections: [
            {
              heading: 'Reconciliation Summary',
              lines: [
                `Bank Entries: ${job.summary.totalLeftEntries} | Ledger Entries: ${job.summary.totalRightEntries}`,
                `Exact Matched: ${job.summary.exactMatched} | Suggested Matches: ${job.summary.suggestedMatches}`,
                `Unmatched Bank: ${job.summary.unmatchedLeft} | Unmatched Ledger: ${job.summary.unmatchedRight}`,
                `Duplicate Candidates: ${job.summary.duplicateCandidates}`,
              ],
            },
            {
              heading: 'Transaction Details',
              lines: results.map(
                (r) =>
                  `[${r.matchStatus}] Conf ${Math.round(r.confidence * 100)}% — ${r.explanation}`,
              ),
            },
          ],
          disclaimer:
            'Suggested and unmatched entries require qualified review and approval before finalization.',
        });
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', `attachment; filename="bank-recon-${job._id}.pdf"`);
        res.send(buf);
      } else {
        const buf = await buildExcelWorkbookBuffer([
          {
            name: 'Reconciliation Summary',
            columns: [
              { header: 'Metric', key: 'metric', width: 28 },
              { header: 'Value', key: 'value', width: 32 },
            ],
            rows: Object.entries(job.summary).map(([k, v]) => ({ metric: k, value: v })),
          },
          {
            name: 'Line Items',
            columns: [
              { header: 'Status', key: 'matchStatus', width: 20 },
              { header: 'Bank Date', key: 'bankDate', width: 14 },
              { header: 'Bank Amount', key: 'bankAmount', width: 14 },
              { header: 'Ledger Date', key: 'ledgerDate', width: 14 },
              { header: 'Ledger Amount', key: 'ledgerAmount', width: 14 },
              { header: 'Amount Diff', key: 'amountDifference', width: 14 },
              { header: 'Confidence', key: 'confidence', width: 12 },
              { header: 'Explanation', key: 'explanation', width: 55 },
            ],
            rows: results.map((r) => ({
              matchStatus: r.matchStatus,
              bankDate: (r.leftEntry as { date?: string } | undefined)?.date || '',
              bankAmount: (r.leftEntry as { amount?: number } | undefined)?.amount ?? '',
              ledgerDate: (r.rightEntry as { date?: string } | undefined)?.date || '',
              ledgerAmount: (r.rightEntry as { amount?: number } | undefined)?.amount ?? '',
              amountDifference: r.amountDifference,
              confidence: r.confidence,
              explanation: r.explanation,
            })),
          },
        ]);
        res.setHeader(
          'Content-Type',
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        );
        res.setHeader('Content-Disposition', `attachment; filename="bank-recon-${job._id}.xlsx"`);
        res.send(buf);
      }
    } catch (err) {
      next(err);
    }
  },
);
