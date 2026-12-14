import { Router } from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import {
  authenticate,
  requireOfficeMember,
  requireOwner,
  requirePermission,
  verifyClientAccessForId,
} from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import {
  AuditChecklist,
  AuditFinding,
  AuditWorkingPaper,
  AuditWorkspace,
  DocumentExtraction,
  DocumentRequest,
  EmployeeAssignment,
  Membership,
  ReconciliationJob,
  ReconciliationResult,
  Task,
} from '../models/index.js';
import {
  assertSubscriptionAllowsAiAudit,
  requireWritableSubscriptionMiddleware,
} from '../services/subscriptionService.js';
import {
  buildDraftAuditReport,
  computeWorkspaceProgress,
  generateChecklistForWorkspace,
  generateDraftWorkingPaper,
  normalizeTabularRowsToTx,
  runBankReconciliationEngine,
  runExpenseIncomeVerification,
  runPurchaseSalesGstReconciliation,
  type NormalizedTx,
} from '../services/auditEngineService.js';
import {
  exportWorkingPaperToExcel,
  exportWorkingPaperToPdf,
} from '../services/auditExportService.js';
import { recordAuditLog } from '../services/auditLogService.js';
import { ForbiddenError, NotFoundError } from '../utils/errors.js';

export const auditRouter = Router();

auditRouter.use(authenticate, requireOfficeMember, requireWritableSubscriptionMiddleware);

const createWorkspaceSchema = z
  .object({
    clientId: z.string().refine((v) => mongoose.isValidObjectId(v), 'Invalid clientId'),
    financialYear: z.string().min(4).max(20).default('2025-26'),
    title: z.string().min(2).max(200),
    auditType: z
      .enum(['STATUTORY_AUDIT', 'TAX_AUDIT', 'GST_AUDIT', 'INTERNAL_AUDIT', 'CUSTOM'])
      .default('STATUTORY_AUDIT'),
    auditCategory: z.string().max(80).default('Statutory Audit'),
    auditScope: z.string().min(3).max(2000),
    targetDays: z.number().int().min(1).max(90).default(2),
    assignedEmployeeIds: z
      .array(z.string().refine((v) => mongoose.isValidObjectId(v), 'Invalid employeeId'))
      .default([]),
  })
  .strict();

const workspaceIdParam = z.object({
  workspaceId: z.string().refine((v) => mongoose.isValidObjectId(v), 'Invalid workspaceId'),
});

const jobIdParam = z.object({
  jobId: z.string().refine((v) => mongoose.isValidObjectId(v), 'Invalid jobId'),
});

const resultIdParam = z.object({
  resultId: z.string().refine((v) => mongoose.isValidObjectId(v), 'Invalid resultId'),
});

const findingIdParam = z.object({
  findingId: z.string().refine((v) => mongoose.isValidObjectId(v), 'Invalid findingId'),
});

const paperIdParam = z.object({
  paperId: z.string().refine((v) => mongoose.isValidObjectId(v), 'Invalid paperId'),
});

const checklistUpdateSchema = z
  .object({
    itemKey: z.string().min(1).max(80),
    status: z.enum(['MISSING', 'REQUESTED', 'RECEIVED', 'VERIFIED', 'NOT_APPLICABLE']).optional(),
    requestFromClient: z.boolean().optional(),
    notes: z.string().max(500).optional(),
  })
  .strict();

const txSchema = z.object({
  date: z.string().min(4),
  amount: z.number(),
  narration: z.string().default(''),
  reference: z.string().optional(),
  sourceDocument: z.string().default('Manual / Uploaded Statement'),
  sourceReference: z.string().optional(),
});

const bankReconSchema = z
  .object({
    bankEntries: z.array(txSchema).optional(),
    ledgerEntries: z.array(txSchema).optional(),
    bankExtractionId: z
      .string()
      .refine((v) => mongoose.isValidObjectId(v), 'Invalid bankExtractionId')
      .optional(),
    ledgerExtractionId: z
      .string()
      .refine((v) => mongoose.isValidObjectId(v), 'Invalid ledgerExtractionId')
      .optional(),
  })
  .strict();

const invoiceSchema = z.object({
  invoiceNumber: z.string().min(1),
  invoiceDate: z.string().min(4),
  gstin: z.string().optional(),
  partyName: z.string().min(1),
  taxableValue: z.number(),
  cgst: z.number().optional(),
  sgst: z.number().optional(),
  igst: z.number().optional(),
  totalAmount: z.number(),
  sourceDocument: z.string().optional(),
  sourceReference: z.string().optional(),
});

const gstReconSchema = z
  .object({
    booksInvoices: z.array(invoiceSchema),
    gstInvoices: z.array(invoiceSchema),
  })
  .strict();

const expenseIncomeSchema = z
  .object({
    entries: z.array(
      z.object({
        date: z.string().min(4),
        category: z.string().min(1),
        partyName: z.string().min(1),
        amount: z.number(),
        voucherRef: z.string().optional(),
        entryType: z.enum(['EXPENSE', 'INCOME']),
        sourceDocument: z.string().optional(),
        sourceReference: z.string().optional(),
      }),
    ),
  })
  .strict();

const reviewFindingSchema = z
  .object({
    status: z.enum([
      'PENDING_REVIEW',
      'CONFIRMED',
      'REJECTED',
      'RESOLVED',
      'ESCALATED',
    ]),
    comment: z.string().max(1500).optional(),
    createInvestigationTask: z.boolean().optional(),
    requestDocumentTitle: z.string().max(180).optional(),
  })
  .strict();

const approveMatchSchema = z
  .object({
    matchStatus: z.enum(['APPROVED', 'MANUAL_MATCHED', 'MISMATCH']),
    note: z.string().max(500).optional(),
  })
  .strict();

const caSignOffSchema = z
  .object({
    caSignOffNote: z.string().min(3).max(1000),
  })
  .strict();

async function getAuthorizedWorkspace(
  req: Parameters<typeof verifyClientAccessForId>[0],
  workspaceId: string,
) {
  const workspace = await AuditWorkspace.findOne({
    _id: new mongoose.Types.ObjectId(workspaceId),
    office_id: req.auth!.officeId,
  });
  if (!workspace) {
    throw new NotFoundError('Audit workspace not found');
  }
  await verifyClientAccessForId(req, String(workspace.clientId));
  return workspace;
}

auditRouter.get('/workspaces', requirePermission('audit.view'), async (req, res, next) => {
  try {
    const filter: Record<string, unknown> = { office_id: req.auth!.officeId };
    if (typeof req.query.clientId === 'string' && mongoose.isValidObjectId(req.query.clientId)) {
      filter.clientId = new mongoose.Types.ObjectId(req.query.clientId);
    }
    if (typeof req.query.financialYear === 'string' && req.query.financialYear) {
      filter.financialYear = req.query.financialYear;
    }

    if (req.auth!.role === 'EMPLOYEE') {
      const assignments = await EmployeeAssignment.find({
        office_id: req.auth!.officeId,
        employeeUserId: req.auth!.userId,
        isActive: true,
      }).select('clientId');
      const allowedIds = assignments.map((a) => a.clientId);
      if (filter.clientId) {
        const reqClientObj = filter.clientId as mongoose.Types.ObjectId;
        if (!allowedIds.some((id) => id.equals(reqClientObj))) {
          throw new ForbiddenError('You are not assigned to this client');
        }
      } else {
        filter.clientId = { $in: allowedIds };
      }
    }

    const workspaces = await AuditWorkspace.find(filter).sort({ createdAt: -1 }).lean();
    res.json({
      workspaces: workspaces.map((w) => ({
        id: String(w._id),
        clientId: String(w.clientId),
        financialYear: w.financialYear,
        title: w.title,
        auditType: w.auditType,
        auditCategory: w.auditCategory,
        auditScope: w.auditScope,
        targetDays: w.targetDays,
        auditStatus: w.auditStatus,
        reviewStatus: w.reviewStatus,
        completionStatus: w.completionStatus,
        totalTransactionsAnalyzed: w.totalTransactionsAnalyzed,
        createdAt: w.createdAt,
      })),
    });
  } catch (err) {
    next(err);
  }
});

auditRouter.post(
  '/workspaces',
  requirePermission('audit.review'),
  validate({ body: createWorkspaceSchema }),
  async (req, res, next) => {
    try {
      await verifyClientAccessForId(req, req.body.clientId);
      await assertSubscriptionAllowsAiAudit(req.auth!.officeId!);

      const empIds = Array.from(new Set(req.body.assignedEmployeeIds as string[])).map(
        (id) => new mongoose.Types.ObjectId(id),
      );
      if (empIds.length > 0) {
        const validCount = await Membership.countDocuments({
          office_id: req.auth!.officeId,
          userId: { $in: empIds },
          role: 'EMPLOYEE',
          status: 'ACTIVE',
        });
        if (validCount !== empIds.length) {
          throw new ForbiddenError('Assigned employees must belong to this office');
        }
      }

      const workspace = await AuditWorkspace.create({
        office_id: req.auth!.officeId,
        clientId: new mongoose.Types.ObjectId(req.body.clientId),
        financialYear: req.body.financialYear,
        title: req.body.title.trim(),
        auditType: req.body.auditType,
        auditCategory: req.body.auditCategory,
        auditScope: req.body.auditScope.trim(),
        targetDays: req.body.targetDays,
        assignedEmployeeIds: empIds,
        createdByUserId: req.auth!.userId,
      });

      const checklist = await generateChecklistForWorkspace({
        officeId: req.auth!.officeId!,
        workspaceId: workspace._id as mongoose.Types.ObjectId,
        clientId: workspace.clientId,
        financialYear: workspace.financialYear,
        auditType: workspace.auditType,
      });

      await recordAuditLog({
        officeId: req.auth!.officeId,
        actorUserId: req.auth!.userId,
        actorRole: req.auth!.role,
        action: 'AUDIT_WORKSPACE_CREATED',
        targetType: 'AuditWorkspace',
        targetId: String(workspace._id),
        ipAddress: req.ip,
      });

      res.status(201).json({
        workspace: {
          id: String(workspace._id),
          clientId: String(workspace.clientId),
          financialYear: workspace.financialYear,
          title: workspace.title,
          auditType: workspace.auditType,
          auditCategory: workspace.auditCategory,
          auditScope: workspace.auditScope,
          targetDays: workspace.targetDays,
          auditStatus: workspace.auditStatus,
          reviewStatus: workspace.reviewStatus,
          completionStatus: workspace.completionStatus,
        },
        checklist,
      });
    } catch (err) {
      next(err);
    }
  },
);

auditRouter.get(
  '/workspaces/:workspaceId',
  requirePermission('audit.view'),
  validate({ params: workspaceIdParam }),
  async (req, res, next) => {
    try {
      const workspace = await getAuthorizedWorkspace(req, req.params.workspaceId);
      const [checklist, progress, recJobs, workingPapers] = await Promise.all([
        AuditChecklist.findOne({ workspaceId: workspace._id, office_id: req.auth!.officeId }).lean(),
        computeWorkspaceProgress({
          officeId: req.auth!.officeId!,
          workspaceId: workspace._id as mongoose.Types.ObjectId,
        }),
        ReconciliationJob.find({ workspaceId: workspace._id, office_id: req.auth!.officeId })
          .sort({ createdAt: -1 })
          .lean(),
        AuditWorkingPaper.find({ workspaceId: workspace._id, office_id: req.auth!.officeId })
          .sort({ createdAt: -1 })
          .lean(),
      ]);

      res.json({
        workspace: {
          id: String(workspace._id),
          clientId: String(workspace.clientId),
          financialYear: workspace.financialYear,
          title: workspace.title,
          auditType: workspace.auditType,
          auditCategory: workspace.auditCategory,
          auditScope: workspace.auditScope,
          targetDays: workspace.targetDays,
          auditStatus: workspace.auditStatus,
          reviewStatus: workspace.reviewStatus,
          completionStatus: workspace.completionStatus,
          totalTransactionsAnalyzed: workspace.totalTransactionsAnalyzed,
          caSignOffNote: workspace.caSignOffNote,
          approvedAt: workspace.approvedAt,
        },
        checklist,
        progress,
        reconciliationJobs: recJobs.map((j) => ({
          id: String(j._id),
          jobType: j.jobType,
          status: j.status,
          summary: j.summary,
          createdAt: j.createdAt,
        })),
        workingPapers: workingPapers.map((p) => ({
          id: String(p._id),
          title: p.title,
          finalStatus: p.finalStatus,
          createdAt: p.createdAt,
        })),
      });
    } catch (err) {
      next(err);
    }
  },
);

auditRouter.get(
  '/workspaces/:workspaceId/progress',
  requirePermission('audit.view'),
  validate({ params: workspaceIdParam }),
  async (req, res, next) => {
    try {
      const workspace = await getAuthorizedWorkspace(req, req.params.workspaceId);
      const progress = await computeWorkspaceProgress({
        officeId: req.auth!.officeId!,
        workspaceId: workspace._id as mongoose.Types.ObjectId,
      });
      res.json({ progress });
    } catch (err) {
      next(err);
    }
  },
);

auditRouter.patch(
  '/workspaces/:workspaceId/checklist',
  requirePermission('audit.review'),
  validate({ params: workspaceIdParam, body: checklistUpdateSchema }),
  async (req, res, next) => {
    try {
      const workspace = await getAuthorizedWorkspace(req, req.params.workspaceId);
      const checklist = await AuditChecklist.findOne({
        workspaceId: workspace._id,
        office_id: req.auth!.officeId,
      });
      if (!checklist) throw new NotFoundError('Checklist not found');

      const item = checklist.items.find((i) => i.itemKey === req.body.itemKey);
      if (!item) throw new NotFoundError('Checklist item not found');

      if (req.body.status) item.status = req.body.status;
      if (req.body.notes !== undefined) item.notes = req.body.notes;

      if (req.body.requestFromClient) {
        const docReq = await DocumentRequest.create({
          office_id: req.auth!.officeId,
          clientId: workspace.clientId,
          financialYear: workspace.financialYear,
          title: `Audit Requirement: ${item.label}`,
          description: `Requested for audit workspace "${workspace.title}"`,
          category: item.category,
          requestedByUserId: req.auth!.userId,
        });
        item.status = 'REQUESTED';
        item.linkedRequestId = docReq._id as mongoose.Types.ObjectId;
      }

      await checklist.save();
      res.json({ checklist });
    } catch (err) {
      next(err);
    }
  },
);

auditRouter.post(
  '/workspaces/:workspaceId/bank-reconciliation',
  requirePermission('audit.review'),
  validate({ params: workspaceIdParam, body: bankReconSchema }),
  async (req, res, next) => {
    try {
      const workspace = await getAuthorizedWorkspace(req, req.params.workspaceId);

      let bankEntries: NormalizedTx[] = req.body.bankEntries || [];
      let ledgerEntries: NormalizedTx[] = req.body.ledgerEntries || [];

      if (req.body.bankExtractionId) {
        const ext = await DocumentExtraction.findOne({
          _id: new mongoose.Types.ObjectId(req.body.bankExtractionId),
          office_id: req.auth!.officeId,
          clientId: workspace.clientId,
        }).lean();
        if (!ext) throw new NotFoundError('Bank extraction not found for this client');
        bankEntries = normalizeTabularRowsToTx(ext.tabularRows, ext.originalFileName);
      }

      if (req.body.ledgerExtractionId) {
        const ext = await DocumentExtraction.findOne({
          _id: new mongoose.Types.ObjectId(req.body.ledgerExtractionId),
          office_id: req.auth!.officeId,
          clientId: workspace.clientId,
        }).lean();
        if (!ext) throw new NotFoundError('Ledger extraction not found for this client');
        ledgerEntries = normalizeTabularRowsToTx(ext.tabularRows, ext.originalFileName);
      }

      const result = await runBankReconciliationEngine({
        officeId: req.auth!.officeId!,
        workspaceId: workspace._id as mongoose.Types.ObjectId,
        clientId: workspace.clientId,
        financialYear: workspace.financialYear,
        userId: req.auth!.userId,
        bankEntries,
        ledgerEntries,
      });

      await recordAuditLog({
        officeId: req.auth!.officeId,
        actorUserId: req.auth!.userId,
        actorRole: req.auth!.role,
        action: 'BANK_RECONCILIATION_RUN',
        targetType: 'ReconciliationJob',
        targetId: String(result.job._id),
        ipAddress: req.ip,
      });

      res.status(201).json({
        job: {
          id: String(result.job._id),
          status: result.job.status,
          summary: result.job.summary,
        },
        resultsCount: result.resultsCount,
        findingsCount: result.findingsCount,
      });
    } catch (err) {
      next(err);
    }
  },
);

auditRouter.post(
  '/workspaces/:workspaceId/gst-reconciliation',
  requirePermission('audit.review'),
  validate({ params: workspaceIdParam, body: gstReconSchema }),
  async (req, res, next) => {
    try {
      const workspace = await getAuthorizedWorkspace(req, req.params.workspaceId);
      const result = await runPurchaseSalesGstReconciliation({
        officeId: req.auth!.officeId!,
        workspaceId: workspace._id as mongoose.Types.ObjectId,
        clientId: workspace.clientId,
        financialYear: workspace.financialYear,
        userId: req.auth!.userId,
        booksInvoices: req.body.booksInvoices,
        gstInvoices: req.body.gstInvoices,
      });

      res.status(201).json({
        job: {
          id: String(result.job._id),
          status: result.job.status,
          summary: result.job.summary,
        },
        findingsCount: result.findingsCount,
      });
    } catch (err) {
      next(err);
    }
  },
);

auditRouter.post(
  '/workspaces/:workspaceId/expense-income-check',
  requirePermission('audit.review'),
  validate({ params: workspaceIdParam, body: expenseIncomeSchema }),
  async (req, res, next) => {
    try {
      const workspace = await getAuthorizedWorkspace(req, req.params.workspaceId);
      const findings = await runExpenseIncomeVerification({
        officeId: req.auth!.officeId!,
        workspaceId: workspace._id as mongoose.Types.ObjectId,
        clientId: workspace.clientId,
        financialYear: workspace.financialYear,
        entries: req.body.entries,
      });

      res.status(201).json({ findingsCount: findings.length });
    } catch (err) {
      next(err);
    }
  },
);

auditRouter.get(
  '/reconciliations/:jobId',
  requirePermission('audit.view'),
  validate({ params: jobIdParam }),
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

      res.json({
        job: {
          id: String(job._id),
          jobType: job.jobType,
          status: job.status,
          summary: job.summary,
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
  },
);

auditRouter.patch(
  '/reconciliation-results/:resultId/approve',
  requirePermission('audit.review'),
  validate({ params: resultIdParam, body: approveMatchSchema }),
  async (req, res, next) => {
    try {
      const result = await ReconciliationResult.findOne({
        _id: new mongoose.Types.ObjectId(req.params.resultId),
        office_id: req.auth!.officeId,
      });
      if (!result) throw new NotFoundError('Reconciliation item not found');

      await verifyClientAccessForId(req, String(result.clientId));

      result.matchStatus = req.body.matchStatus;
      result.reviewedByUserId = req.auth!.userId;
      result.reviewedAt = new Date();
      if (req.body.note) {
        result.explanation = `${result.explanation} [CA Note: ${req.body.note}]`;
      }
      await result.save();

      res.json({
        result: {
          id: String(result._id),
          matchStatus: result.matchStatus,
          explanation: result.explanation,
          reviewedAt: result.reviewedAt,
        },
      });
    } catch (err) {
      next(err);
    }
  },
);

auditRouter.get('/findings', requirePermission('audit.view'), async (req, res, next) => {
  try {
    const filter: Record<string, unknown> = { office_id: req.auth!.officeId };
    if (typeof req.query.workspaceId === 'string' && mongoose.isValidObjectId(req.query.workspaceId)) {
      filter.workspaceId = new mongoose.Types.ObjectId(req.query.workspaceId);
    }
    if (typeof req.query.clientId === 'string' && mongoose.isValidObjectId(req.query.clientId)) {
      filter.clientId = new mongoose.Types.ObjectId(req.query.clientId);
    }
    if (typeof req.query.riskLevel === 'string' && req.query.riskLevel) {
      filter.riskLevel = req.query.riskLevel;
    }
    if (typeof req.query.status === 'string' && req.query.status) {
      filter.status = req.query.status;
    }
    if (typeof req.query.category === 'string' && req.query.category) {
      filter.category = req.query.category;
    }

    if (req.auth!.role === 'EMPLOYEE') {
      const assignments = await EmployeeAssignment.find({
        office_id: req.auth!.officeId,
        employeeUserId: req.auth!.userId,
        isActive: true,
      }).select('clientId');
      const allowedIds = assignments.map((a) => a.clientId);
      if (filter.clientId) {
        const reqClientObj = filter.clientId as mongoose.Types.ObjectId;
        if (!allowedIds.some((id) => id.equals(reqClientObj))) {
          throw new ForbiddenError('You are not assigned to this client');
        }
      } else {
        filter.clientId = { $in: allowedIds };
      }
    }

    const findings = await AuditFinding.find(filter).sort({ createdAt: -1 }).limit(200).lean();
    res.json({
      findings: findings.map((f) => ({
        id: String(f._id),
        workspaceId: String(f.workspaceId),
        clientId: String(f.clientId),
        financialYear: f.financialYear,
        category: f.category,
        riskLevel: f.riskLevel,
        status: f.status,
        title: f.title,
        explanation: f.explanation,
        evidence: f.evidence,
        amountImpact: f.amountImpact,
        confidence: f.confidence,
        reviewerComment: f.reviewerComment,
        reviewHistory: f.reviewHistory,
        createdAt: f.createdAt,
      })),
    });
  } catch (err) {
    next(err);
  }
});

auditRouter.patch(
  '/findings/:findingId/review',
  requirePermission('audit.review'),
  validate({ params: findingIdParam, body: reviewFindingSchema }),
  async (req, res, next) => {
    try {
      const finding = await AuditFinding.findOne({
        _id: new mongoose.Types.ObjectId(req.params.findingId),
        office_id: req.auth!.officeId,
      });
      if (!finding) throw new NotFoundError('Audit finding not found');

      await verifyClientAccessForId(req, String(finding.clientId));

      const prevStatus = finding.status;
      finding.status = req.body.status;
      finding.reviewerUserId = req.auth!.userId;
      finding.reviewedAt = new Date();
      if (req.body.comment !== undefined) finding.reviewerComment = req.body.comment;

      finding.reviewHistory.push({
        previousStatus: prevStatus,
        newStatus: req.body.status,
        reviewerUserId: req.auth!.userId,
        reviewerRole: req.auth!.role!,
        comment: req.body.comment,
        timestamp: new Date(),
      });

      if (req.body.createInvestigationTask) {
        const task = await Task.create({
          office_id: req.auth!.officeId,
          clientId: finding.clientId,
          title: `Investigate Finding: ${finding.title}`,
          description: finding.explanation,
          priority: finding.riskLevel === 'CRITICAL' || finding.riskLevel === 'HIGH' ? 'HIGH' : 'MEDIUM',
          createdByUserId: req.auth!.userId,
        });
        finding.linkedTaskId = task._id as mongoose.Types.ObjectId;
      }

      if (req.body.requestDocumentTitle) {
        const docReq = await DocumentRequest.create({
          office_id: req.auth!.officeId,
          clientId: finding.clientId,
          financialYear: finding.financialYear,
          title: req.body.requestDocumentTitle,
          description: `Supporting evidence requested for finding: ${finding.title}`,
          category: 'SUPPORTING_INVOICES',
          requestedByUserId: req.auth!.userId,
        });
        finding.linkedRequestId = docReq._id as mongoose.Types.ObjectId;
      }

      await finding.save();

      await recordAuditLog({
        officeId: req.auth!.officeId,
        actorUserId: req.auth!.userId,
        actorRole: req.auth!.role,
        action: 'AUDIT_FINDING_REVIEWED',
        targetType: 'AuditFinding',
        targetId: String(finding._id),
        details: { previousStatus: prevStatus, newStatus: finding.status },
        ipAddress: req.ip,
      });

      res.json({
        finding: {
          id: String(finding._id),
          status: finding.status,
          reviewerComment: finding.reviewerComment,
          reviewHistory: finding.reviewHistory,
          linkedTaskId: finding.linkedTaskId ? String(finding.linkedTaskId) : undefined,
          linkedRequestId: finding.linkedRequestId ? String(finding.linkedRequestId) : undefined,
        },
      });
    } catch (err) {
      next(err);
    }
  },
);

auditRouter.post(
  '/workspaces/:workspaceId/working-papers',
  requirePermission('audit.review'),
  validate({ params: workspaceIdParam }),
  async (req, res, next) => {
    try {
      const workspace = await getAuthorizedWorkspace(req, req.params.workspaceId);
      const paper = await generateDraftWorkingPaper({
        officeId: req.auth!.officeId!,
        workspaceId: workspace._id as mongoose.Types.ObjectId,
        userId: req.auth!.userId,
      });

      if (!paper) throw new NotFoundError('Workspace not found');

      res.status(201).json({
        workingPaper: {
          id: String(paper._id),
          title: paper.title,
          auditObjective: paper.auditObjective,
          sourceDocuments: paper.sourceDocuments,
          proceduresPerformed: paper.proceduresPerformed,
          reconciliationSummary: paper.reconciliationSummary,
          exceptionsIdentified: paper.exceptionsIdentified,
          pendingIssues: paper.pendingIssues,
          finalStatus: paper.finalStatus,
        },
      });
    } catch (err) {
      next(err);
    }
  },
);

auditRouter.get(
  '/working-papers/:paperId/export',
  validate({ params: paperIdParam }),
  (req, res, next) => {
    if (req.auth?.role === 'CA_OWNER') {
      next();
      return;
    }
    requirePermission('reports.export')(req, res, next);
  },
  async (req, res, next) => {
    try {
      const paper = await AuditWorkingPaper.findOne({
        _id: new mongoose.Types.ObjectId(req.params.paperId),
        office_id: req.auth!.officeId,
      });
      if (!paper) throw new NotFoundError('Working paper not found');

      await verifyClientAccessForId(req, String(paper.clientId));

      const format = req.query.format === 'pdf' ? 'pdf' : 'xlsx';
      if (format === 'pdf') {
        const buf = await exportWorkingPaperToPdf(paper);
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', `attachment; filename="working-paper-${paper._id}.pdf"`);
        res.send(buf);
      } else {
        const buf = await exportWorkingPaperToExcel(paper);
        res.setHeader(
          'Content-Type',
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        );
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="working-paper-${paper._id}.xlsx"`,
        );
        res.send(buf);
      }
    } catch (err) {
      next(err);
    }
  },
);

auditRouter.get(
  '/workspaces/:workspaceId/draft-report',
  requirePermission('audit.view'),
  validate({ params: workspaceIdParam }),
  async (req, res, next) => {
    try {
      const workspace = await getAuthorizedWorkspace(req, req.params.workspaceId);
      const report = await buildDraftAuditReport({
        officeId: req.auth!.officeId!,
        workspaceId: workspace._id as mongoose.Types.ObjectId,
      });
      res.json({ report });
    } catch (err) {
      next(err);
    }
  },
);

// Only qualified CA_OWNER can perform final CA sign-off; never auto-signed
auditRouter.post(
  '/workspaces/:workspaceId/ca-signoff',
  requireOwner,
  validate({ params: workspaceIdParam, body: caSignOffSchema }),
  async (req, res, next) => {
    try {
      const workspace = await getAuthorizedWorkspace(req, req.params.workspaceId);
      workspace.reviewStatus = 'CA_APPROVED';
      workspace.completionStatus = 'SIGNED_OFF_BY_CA';
      workspace.auditStatus = 'COMPLETED';
      workspace.approvedByCaUserId = req.auth!.userId;
      workspace.approvedAt = new Date();
      workspace.caSignOffNote = req.body.caSignOffNote;
      await workspace.save();

      await AuditWorkingPaper.updateMany(
        { workspaceId: workspace._id, office_id: req.auth!.officeId },
        {
          $set: {
            finalStatus: 'APPROVED_BY_CA',
            approvedByCaUserId: req.auth!.userId,
            approvedAt: new Date(),
          },
        },
      );

      await recordAuditLog({
        officeId: req.auth!.officeId,
        actorUserId: req.auth!.userId,
        actorRole: req.auth!.role,
        action: 'AUDIT_WORKSPACE_CA_SIGNOFF',
        targetType: 'AuditWorkspace',
        targetId: String(workspace._id),
        ipAddress: req.ip,
      });

      res.json({
        workspace: {
          id: String(workspace._id),
          auditStatus: workspace.auditStatus,
          reviewStatus: workspace.reviewStatus,
          completionStatus: workspace.completionStatus,
          approvedAt: workspace.approvedAt,
          caSignOffNote: workspace.caSignOffNote,
        },
      });
    } catch (err) {
      next(err);
    }
  },
);
