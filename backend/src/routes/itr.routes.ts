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
import { EmployeeAssignment, ItrRecord } from '../models/index.js';
import { recordAuditLog } from '../services/auditLogService.js';
import { requireWritableSubscriptionMiddleware } from '../services/subscriptionService.js';
import { buildExcelWorkbookBuffer, buildPdfReportBuffer } from '../services/exportService.js';
import { computeDraftItrSummary, gatherItrInitialData } from '../services/itrService.js';
import { ForbiddenError, NotFoundError } from '../utils/errors.js';

export const itrRouter = Router();

itrRouter.use(authenticate, requireOfficeMember, requireWritableSubscriptionMiddleware);

function requireItrAccess(req: Parameters<typeof verifyClientAccessForId>[0], mode: 'view' | 'edit') {
  if (req.auth?.role === 'CA_OWNER') return;
  if (req.auth?.role !== 'EMPLOYEE') throw new ForbiddenError('Office staff privileges required');
  const p = req.auth.permissions;
  if (mode === 'view') {
    if (!p.includes('audit.view') && !p.includes('reports.view') && !p.includes('clients.view')) {
      throw new ForbiddenError('Missing audit.view, reports.view, or clients.view permission');
    }
  } else if (!p.includes('audit.review') && !p.includes('clients.edit')) {
    throw new ForbiddenError('Missing audit.review or clients.edit permission');
  }
}

const createItrSchema = z
  .object({
    clientId: z.string().refine((v) => mongoose.isValidObjectId(v), 'Invalid clientId'),
    financialYear: z.string().min(4).max(20).default('2025-26'),
    assessmentYear: z.string().min(4).max(20).default('2026-27'),
    itrFormType: z
      .enum(['ITR-1', 'ITR-2', 'ITR-3', 'ITR-4', 'ITR-5', 'ITR-6', 'OTHER'])
      .default('ITR-1'),
    regime: z.enum(['NEW', 'OLD']).default('NEW'),
  })
  .strict();

const itrIdParam = z.object({
  itrId: z.string().refine((v) => mongoose.isValidObjectId(v), 'Invalid itrId'),
});

const lineItemSchema = z.object({
  itemKey: z.string().min(1),
  category: z.string().min(1),
  description: z.string().min(1),
  amount: z.number().min(0),
  sourceDocument: z.string().min(1),
  sourceReference: z.string().optional(),
  verified: z.boolean().default(false),
});

const taxPaidItemSchema = z.object({
  taxType: z.enum(['TDS', 'ADVANCE_TAX', 'SELF_ASSESSMENT']),
  description: z.string().min(1),
  amount: z.number().min(0),
  challanOrDeductorRef: z.string().optional(),
  sourceDocument: z.string().min(1),
  sourceReference: z.string().optional(),
  verified: z.boolean().default(false),
});

const updateItrSchema = z
  .object({
    regime: z.enum(['NEW', 'OLD']).optional(),
    itrFormType: z.enum(['ITR-1', 'ITR-2', 'ITR-3', 'ITR-4', 'ITR-5', 'ITR-6', 'OTHER']).optional(),
    incomeItems: z.array(lineItemSchema).optional(),
    deductionItems: z.array(lineItemSchema).optional(),
    taxesPaidItems: z.array(taxPaidItemSchema).optional(),
    missingItems: z.array(z.string()).optional(),
    status: z.enum(['DRAFT', 'NEEDS_INFO', 'UNDER_REVIEW']).optional(),
    reviewNote: z.string().max(1500).optional(),
    correctionNote: z.string().max(500).optional(),
  })
  .strict();

itrRouter.get('/workspaces', async (req, res, next) => {
  try {
    requireItrAccess(req, 'view');
    const filter: Record<string, unknown> = { office_id: req.auth!.officeId };
    const clientIdQ = typeof req.query.clientId === 'string' ? req.query.clientId : undefined;
    const fyQ = typeof req.query.financialYear === 'string' ? req.query.financialYear : undefined;
    if (fyQ) filter.financialYear = fyQ;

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

    const workspaces = await ItrRecord.find(filter).sort({ createdAt: -1 }).lean();
    res.json({ workspaces });
  } catch (err) {
    next(err);
  }
});

itrRouter.post('/workspaces', validate({ body: createItrSchema }), async (req, res, next) => {
  try {
    requireItrAccess(req, 'edit');
    await verifyClientAccessForId(req, req.body.clientId);
    const clientObjId = new mongoose.Types.ObjectId(req.body.clientId);

    const initial = await gatherItrInitialData({
      officeId: req.auth!.officeId!,
      clientId: clientObjId,
      financialYear: req.body.financialYear,
    });

    const draftCalculation = computeDraftItrSummary({
      regime: req.body.regime,
      incomeItems: initial.incomeItems,
      deductionItems: [],
      taxesPaidItems: [],
    });

    const workspace = await ItrRecord.create({
      office_id: req.auth!.officeId,
      clientId: clientObjId,
      financialYear: req.body.financialYear,
      assessmentYear: req.body.assessmentYear,
      itrFormType: req.body.itrFormType,
      regime: req.body.regime,
      linkedDocumentIds: initial.linkedDocumentIds,
      incomeItems: initial.incomeItems,
      missingItems: initial.missingItems,
      draftCalculation,
      status: initial.missingItems.length > 0 ? 'NEEDS_INFO' : 'DRAFT',
      createdByUserId: req.auth!.userId,
    });

    await recordAuditLog({
      officeId: req.auth!.officeId,
      actorUserId: req.auth!.userId,
      actorRole: req.auth!.role,
      action: 'ITR_WORKSPACE_CREATED',
      targetType: 'ItrRecord',
      targetId: String(workspace._id),
      ipAddress: req.ip,
    });

    res.status(201).json({ workspace });
  } catch (err) {
    next(err);
  }
});

itrRouter.get('/workspaces/:itrId', validate({ params: itrIdParam }), async (req, res, next) => {
  try {
    requireItrAccess(req, 'view');
    const workspace = await ItrRecord.findOne({
      _id: new mongoose.Types.ObjectId(req.params.itrId),
      office_id: req.auth!.officeId,
    }).lean();
    if (!workspace) throw new NotFoundError('ITR workspace not found');
    await verifyClientAccessForId(req, String(workspace.clientId));
    res.json({ workspace });
  } catch (err) {
    next(err);
  }
});

itrRouter.patch(
  '/workspaces/:itrId',
  validate({ params: itrIdParam, body: updateItrSchema }),
  async (req, res, next) => {
    try {
      requireItrAccess(req, 'edit');
      const workspace = await ItrRecord.findOne({
        _id: new mongoose.Types.ObjectId(req.params.itrId),
        office_id: req.auth!.officeId,
      });
      if (!workspace) throw new NotFoundError('ITR workspace not found');
      await verifyClientAccessForId(req, String(workspace.clientId));

      const prevGross = workspace.draftCalculation.grossTotalIncome;
      if (req.body.regime) workspace.regime = req.body.regime;
      if (req.body.itrFormType) workspace.itrFormType = req.body.itrFormType;
      if (req.body.incomeItems) workspace.incomeItems = req.body.incomeItems;
      if (req.body.deductionItems) workspace.deductionItems = req.body.deductionItems;
      if (req.body.taxesPaidItems) workspace.taxesPaidItems = req.body.taxesPaidItems;
      if (req.body.missingItems) workspace.missingItems = req.body.missingItems;
      if (req.body.status) workspace.status = req.body.status;
      if (req.body.reviewNote !== undefined) workspace.reviewNote = req.body.reviewNote;

      workspace.draftCalculation = computeDraftItrSummary({
        regime: workspace.regime,
        incomeItems: workspace.incomeItems,
        deductionItems: workspace.deductionItems,
        taxesPaidItems: workspace.taxesPaidItems,
      });

      workspace.correctionHistory.push({
        section: 'ITR_SUMMARY',
        description: 'Updated ITR items and recalculated draft summary',
        previousAmount: prevGross,
        newAmount: workspace.draftCalculation.grossTotalIncome,
        actorUserId: req.auth!.userId,
        actorRole: req.auth!.role!,
        note: req.body.correctionNote,
        timestamp: new Date(),
      });

      await workspace.save();

      await recordAuditLog({
        officeId: req.auth!.officeId,
        actorUserId: req.auth!.userId,
        actorRole: req.auth!.role,
        action: 'ITR_WORKSPACE_UPDATED',
        targetType: 'ItrRecord',
        targetId: String(workspace._id),
        ipAddress: req.ip,
      });

      res.json({ workspace });
    } catch (err) {
      next(err);
    }
  },
);

// Only CA_OWNER can mark ITR summary CA_VERIFIED; never auto-files
itrRouter.post(
  '/workspaces/:itrId/verify',
  requireOwner,
  validate({ params: itrIdParam }),
  async (req, res, next) => {
    try {
      const workspace = await ItrRecord.findOne({
        _id: new mongoose.Types.ObjectId(req.params.itrId),
        office_id: req.auth!.officeId,
      });
      if (!workspace) throw new NotFoundError('ITR workspace not found');
      await verifyClientAccessForId(req, String(workspace.clientId));

      workspace.status = 'CA_VERIFIED';
      workspace.verifiedByCaUserId = req.auth!.userId;
      workspace.verifiedAt = new Date();
      await workspace.save();

      await recordAuditLog({
        officeId: req.auth!.officeId,
        actorUserId: req.auth!.userId,
        actorRole: req.auth!.role,
        action: 'ITR_WORKSPACE_CA_VERIFIED',
        targetType: 'ItrRecord',
        targetId: String(workspace._id),
        ipAddress: req.ip,
      });

      res.json({ workspace });
    } catch (err) {
      next(err);
    }
  },
);

itrRouter.get(
  '/workspaces/:itrId/export',
  validate({ params: itrIdParam }),
  (req, res, next) => {
    if (req.auth?.role === 'CA_OWNER') {
      next();
      return;
    }
    requirePermission('reports.export')(req, res, next);
  },
  async (req, res, next) => {
    try {
      const workspace = await ItrRecord.findOne({
        _id: new mongoose.Types.ObjectId(req.params.itrId),
        office_id: req.auth!.officeId,
      }).lean();
      if (!workspace) throw new NotFoundError('ITR workspace not found');
      await verifyClientAccessForId(req, String(workspace.clientId));

      const format = req.query.format === 'pdf' ? 'pdf' : 'xlsx';
      if (format === 'pdf') {
        const buf = await buildPdfReportBuffer({
          title: `ITR Preparation Summary (${workspace.itrFormType})`,
          subtitle: `FY ${workspace.financialYear} / AY ${workspace.assessmentYear} | Regime: ${workspace.regime} | Status: ${workspace.status}`,
          sections: [
            {
              heading: 'Draft Tax Computation Summary',
              lines: workspace.draftCalculation.explanations,
            },
            {
              heading: 'Income Sources',
              lines: workspace.incomeItems.map(
                (i) =>
                  `${i.category}: ${i.description} = ${i.amount} [Source: ${i.sourceDocument}${i.sourceReference ? ` ${i.sourceReference}` : ''}] (${i.verified ? 'Verified' : 'Unverified'})`,
              ),
            },
            {
              heading: 'Deductions & Taxes Paid',
              lines: [
                ...workspace.deductionItems.map(
                  (d) => `Deduction (${d.category}): ${d.description} = ${d.amount} [Source: ${d.sourceDocument}]`,
                ),
                ...workspace.taxesPaidItems.map(
                  (t) => `${t.taxType}: ${t.description} = ${t.amount} [Source: ${t.sourceDocument}]`,
                ),
              ],
            },
            {
              heading: 'Missing Information / Documents',
              lines: workspace.missingItems,
            },
          ],
          disclaimer: workspace.draftCalculation.disclaimer,
        });
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', `attachment; filename="itr-summary-${workspace._id}.pdf"`);
        res.send(buf);
      } else {
        const buf = await buildExcelWorkbookBuffer([
          {
            name: 'ITR Draft Summary',
            columns: [
              { header: 'Field', key: 'field', width: 32 },
              { header: 'Value', key: 'value', width: 45 },
            ],
            rows: [
              { field: 'Form Type', value: workspace.itrFormType },
              { field: 'Regime', value: workspace.regime },
              { field: 'Financial Year', value: workspace.financialYear },
              { field: 'Assessment Year', value: workspace.assessmentYear },
              { field: 'Gross Total Income', value: workspace.draftCalculation.grossTotalIncome },
              { field: 'Total Deductions', value: workspace.draftCalculation.totalDeductions },
              { field: 'Taxable Income', value: workspace.draftCalculation.taxableIncome },
              {
                field: 'Draft Base Tax Estimate',
                value: workspace.draftCalculation.estimatedTaxBeforeCredits,
              },
              { field: 'Taxes Paid', value: workspace.draftCalculation.totalTaxesPaid },
              {
                field: 'Net Payable / (Refund)',
                value: workspace.draftCalculation.netPayableOrRefund,
              },
              { field: 'Disclaimer', value: workspace.draftCalculation.disclaimer },
            ],
          },
          {
            name: 'Income & Deductions',
            columns: [
              { header: 'Type', key: 'type', width: 14 },
              { header: 'Category', key: 'category', width: 20 },
              { header: 'Description', key: 'description', width: 36 },
              { header: 'Amount', key: 'amount', width: 16 },
              { header: 'Source Document', key: 'sourceDocument', width: 28 },
              { header: 'Verified', key: 'verified', width: 12 },
            ],
            rows: [
              ...workspace.incomeItems.map((i) => ({ type: 'INCOME', ...i })),
              ...workspace.deductionItems.map((d) => ({ type: 'DEDUCTION', ...d })),
            ],
          },
        ]);
        res.setHeader(
          'Content-Type',
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        );
        res.setHeader('Content-Disposition', `attachment; filename="itr-summary-${workspace._id}.xlsx"`);
        res.send(buf);
      }
    } catch (err) {
      next(err);
    }
  },
);
