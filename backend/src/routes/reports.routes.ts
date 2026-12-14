import { Router, type Request } from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import {
  authenticate,
  requireOfficeMember,
  requirePermission,
} from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import {
  AuditFinding,
  AuditLog,
  AuditWorkingPaper,
  Client,
  DocumentRequest,
  EmployeeAssignment,
  GstRecord,
  ItrRecord,
  Notification,
  ReconciliationJob,
  Task,
} from '../models/index.js';
import { recordAuditLog } from '../services/auditLogService.js';
import { buildExcelWorkbookBuffer, buildPdfReportBuffer } from '../services/exportService.js';
import { ForbiddenError, NotFoundError } from '../utils/errors.js';

export const reportsRouter = Router();

reportsRouter.use(authenticate, requireOfficeMember);

const REPORT_TYPES = [
  'office-overview',
  'client-activity',
  'employee-workload',
  'pending-documents',
  'reminder-history',
  'gst-reconciliation',
  'itr-summary',
  'bank-reconciliation',
  'audit-findings',
  'activity-logs',
] as const;

type ReportType = (typeof REPORT_TYPES)[number];

const reportParamSchema = z.object({
  reportType: z.enum(REPORT_TYPES),
});

const reportQuerySchema = z
  .object({
    clientId: z
      .string()
      .refine((v) => mongoose.isValidObjectId(v), 'Invalid clientId')
      .optional(),
    employeeId: z
      .string()
      .refine((v) => mongoose.isValidObjectId(v), 'Invalid employeeId')
      .optional(),
    financialYear: z.string().max(20).optional(),
    status: z.string().max(40).optional(),
    startDate: z.string().optional(),
    endDate: z.string().optional(),
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(25),
    format: z.enum(['xlsx', 'pdf']).optional(),
  })
  .strict();

async function resolveScopedClientFilter(req: Request, requestedClientId?: string) {
  const officeId = req.auth!.officeId!;
  if (req.auth!.role === 'CA_OWNER') {
    return requestedClientId ? new mongoose.Types.ObjectId(requestedClientId) : null;
  }

  const assignments = await EmployeeAssignment.find({
    office_id: officeId,
    employeeUserId: req.auth!.userId,
    isActive: true,
  }).select('clientId');
  const allowedIds = assignments.map((a) => a.clientId);

  if (requestedClientId) {
    const target = new mongoose.Types.ObjectId(requestedClientId);
    if (!allowedIds.some((id) => id.equals(target))) {
      throw new ForbiddenError('You are not assigned to this client');
    }
    return target;
  }

  return allowedIds;
}

async function buildReportData(
  req: Request,
  reportType: ReportType,
  query: z.infer<typeof reportQuerySchema>,
) {
  const officeId = req.auth!.officeId!;
  const scopedClient = await resolveScopedClientFilter(req, query.clientId);

  const clientMatch =
    scopedClient === null
      ? {}
      : Array.isArray(scopedClient)
        ? { clientId: { $in: scopedClient } }
        : { clientId: scopedClient };

  const clientIdFieldMatch =
    scopedClient === null
      ? {}
      : Array.isArray(scopedClient)
        ? { _id: { $in: scopedClient } }
        : { _id: scopedClient };

  const dateFilter: Record<string, Date> = {};
  if (query.startDate) dateFilter.$gte = new Date(query.startDate);
  if (query.endDate) dateFilter.$lte = new Date(query.endDate);
  const createdAtFilter = Object.keys(dateFilter).length > 0 ? { createdAt: dateFilter } : {};

  const skip = (query.page - 1) * query.limit;

  switch (reportType) {
    case 'office-overview': {
      const [clientsCount, pendingDocs, openTasks, openFindings, gstCount, itrCount] =
        await Promise.all([
          Client.countDocuments({ office_id: officeId, status: 'ACTIVE', ...clientIdFieldMatch }),
          DocumentRequest.countDocuments({
            office_id: officeId,
            status: { $in: ['PENDING', 'REJECTED'] },
            ...clientMatch,
          }),
          Task.countDocuments({
            office_id: officeId,
            status: { $nin: ['COMPLETED', 'CANCELLED'] },
            ...clientMatch,
          }),
          AuditFinding.countDocuments({
            office_id: officeId,
            status: { $in: ['AI_DETECTED', 'PENDING_REVIEW', 'ESCALATED'] },
            ...clientMatch,
          }),
          GstRecord.countDocuments({ office_id: officeId, ...clientMatch }),
          ItrRecord.countDocuments({ office_id: officeId, ...clientMatch }),
        ]);

      const rows = [
        { metric: 'Active Clients (in scope)', value: clientsCount },
        { metric: 'Pending Document Requests', value: pendingDocs },
        { metric: 'Open Tasks', value: openTasks },
        { metric: 'Open Audit Findings', value: openFindings },
        { metric: 'GST Reconciliation Records', value: gstCount },
        { metric: 'ITR Workspaces', value: itrCount },
      ];
      return {
        title: 'Office Overview Report',
        columns: [
          { header: 'Metric', key: 'metric', width: 36 },
          { header: 'Value', key: 'value', width: 20 },
        ],
        rows,
        total: rows.length,
      };
    }

    case 'client-activity': {
      const filter = {
        office_id: officeId,
        ...clientIdFieldMatch,
        ...(query.financialYear ? { financialYear: query.financialYear } : {}),
        ...(query.status ? { status: query.status } : {}),
      };
      const [clients, total] = await Promise.all([
        Client.find(filter).sort({ createdAt: -1 }).skip(skip).limit(query.limit).lean(),
        Client.countDocuments(filter),
      ]);
      const rows = clients.map((c) => ({
        clientId: String(c._id),
        businessName: c.businessName,
        clientName: c.clientName,
        entityType: c.entityType,
        financialYear: c.financialYear,
        status: c.status,
      }));
      return {
        title: 'Client Activity Report',
        columns: [
          { header: 'Business Name', key: 'businessName', width: 32 },
          { header: 'Contact Name', key: 'clientName', width: 24 },
          { header: 'Entity Type', key: 'entityType', width: 18 },
          { header: 'Financial Year', key: 'financialYear', width: 14 },
          { header: 'Status', key: 'status', width: 14 },
        ],
        rows,
        total,
      };
    }

    case 'employee-workload': {
      const filter: Record<string, unknown> = {
        office_id: officeId,
        ...clientMatch,
        ...createdAtFilter,
        ...(query.status ? { status: query.status } : {}),
      };
      if (req.auth!.role === 'EMPLOYEE') {
        filter.assignedToUserId = req.auth!.userId;
      } else if (query.employeeId) {
        filter.assignedToUserId = new mongoose.Types.ObjectId(query.employeeId);
      }

      const [tasks, total] = await Promise.all([
        Task.find(filter).sort({ dueDate: 1 }).skip(skip).limit(query.limit).lean(),
        Task.countDocuments(filter),
      ]);
      const rows = tasks.map((t) => ({
        taskId: String(t._id),
        title: t.title,
        priority: t.priority,
        status: t.status,
        assignedToUserId: t.assignedToUserId ? String(t.assignedToUserId) : 'Unassigned',
        dueDate: t.dueDate ? new Date(t.dueDate).toISOString().slice(0, 10) : '',
      }));
      return {
        title: 'Employee Workload & Task Report',
        columns: [
          { header: 'Task Title', key: 'title', width: 36 },
          { header: 'Priority', key: 'priority', width: 12 },
          { header: 'Status', key: 'status', width: 16 },
          { header: 'Assigned Staff ID', key: 'assignedToUserId', width: 26 },
          { header: 'Due Date', key: 'dueDate', width: 14 },
        ],
        rows,
        total,
      };
    }

    case 'pending-documents': {
      const filter: Record<string, unknown> = {
        office_id: officeId,
        ...clientMatch,
        ...createdAtFilter,
        ...(query.financialYear ? { financialYear: query.financialYear } : {}),
        status: query.status || { $in: ['PENDING', 'REJECTED', 'SUBMITTED'] },
      };
      const [reqs, total] = await Promise.all([
        DocumentRequest.find(filter).sort({ createdAt: -1 }).skip(skip).limit(query.limit).lean(),
        DocumentRequest.countDocuments(filter),
      ]);
      const rows = reqs.map((r) => ({
        requestId: String(r._id),
        clientId: String(r.clientId),
        title: r.title,
        category: r.category,
        financialYear: r.financialYear,
        status: r.status,
      }));
      return {
        title: 'Pending Document Requests Report',
        columns: [
          { header: 'Title', key: 'title', width: 36 },
          { header: 'Category', key: 'category', width: 20 },
          { header: 'FY', key: 'financialYear', width: 12 },
          { header: 'Status', key: 'status', width: 14 },
          { header: 'Client ID', key: 'clientId', width: 26 },
        ],
        rows,
        total,
      };
    }

    case 'reminder-history': {
      const filter: Record<string, unknown> = {
        office_id: officeId,
        ...createdAtFilter,
        ...(query.status ? { deliveryStatus: query.status } : {}),
      };
      if (req.auth!.role === 'EMPLOYEE') {
        filter.$or = [
          ...(Array.isArray(scopedClient) ? [{ clientId: { $in: scopedClient } }] : scopedClient ? [{ clientId: scopedClient }] : []),
          { recipientUserId: req.auth!.userId },
        ];
      } else if (scopedClient) {
        filter.clientId = scopedClient;
      }
      const [logs, total] = await Promise.all([
        Notification.find(filter).sort({ createdAt: -1 }).skip(skip).limit(query.limit).lean(),
        Notification.countDocuments(filter),
      ]);
      const rows = logs.map((l) => ({
        channel: l.channel,
        title: l.title,
        deliveryStatus: l.deliveryStatus,
        providerName: l.providerName,
        createdAt: new Date(l.createdAt).toISOString(),
      }));
      return {
        title: 'Reminder & Notification Delivery Report',
        columns: [
          { header: 'Channel', key: 'channel', width: 14 },
          { header: 'Title', key: 'title', width: 36 },
          { header: 'Status', key: 'deliveryStatus', width: 18 },
          { header: 'Provider', key: 'providerName', width: 22 },
          { header: 'Timestamp', key: 'createdAt', width: 26 },
        ],
        rows,
        total,
      };
    }

    case 'gst-reconciliation': {
      const filter: Record<string, unknown> = {
        office_id: officeId,
        ...clientMatch,
        ...createdAtFilter,
        ...(query.financialYear ? { financialYear: query.financialYear } : {}),
        ...(query.status ? { status: query.status } : {}),
      };
      const [recs, total] = await Promise.all([
        GstRecord.find(filter).sort({ createdAt: -1 }).skip(skip).limit(query.limit).lean(),
        GstRecord.countDocuments(filter),
      ]);
      const rows = recs.map((r) => ({
        title: r.title,
        financialYear: r.financialYear,
        period: r.period,
        booksCount: r.summary?.booksCount ?? 0,
        gstCount: r.summary?.gstCount ?? 0,
        mismatchCount: r.summary?.mismatchCount ?? 0,
        status: r.status,
      }));
      return {
        title: 'GST Reconciliation Summary Report',
        columns: [
          { header: 'Title', key: 'title', width: 32 },
          { header: 'FY', key: 'financialYear', width: 12 },
          { header: 'Period', key: 'period', width: 16 },
          { header: 'Books Inv', key: 'booksCount', width: 12 },
          { header: 'GST Inv', key: 'gstCount', width: 12 },
          { header: 'Mismatches', key: 'mismatchCount', width: 12 },
          { header: 'Status', key: 'status', width: 16 },
        ],
        rows,
        total,
      };
    }

    case 'itr-summary': {
      const filter: Record<string, unknown> = {
        office_id: officeId,
        ...clientMatch,
        ...createdAtFilter,
        ...(query.financialYear ? { financialYear: query.financialYear } : {}),
        ...(query.status ? { status: query.status } : {}),
      };
      const [itrs, total] = await Promise.all([
        ItrRecord.find(filter).sort({ createdAt: -1 }).skip(skip).limit(query.limit).lean(),
        ItrRecord.countDocuments(filter),
      ]);
      const rows = itrs.map((i) => ({
        clientId: String(i.clientId),
        itrFormType: i.itrFormType,
        regime: i.regime,
        assessmentYear: i.assessmentYear,
        grossTotalIncome: i.draftCalculation?.grossTotalIncome ?? 0,
        taxableIncome: i.draftCalculation?.taxableIncome ?? 0,
        status: i.status,
      }));
      return {
        title: 'ITR Preparation Summary Report',
        columns: [
          { header: 'Client ID', key: 'clientId', width: 26 },
          { header: 'Form', key: 'itrFormType', width: 10 },
          { header: 'Regime', key: 'regime', width: 10 },
          { header: 'AY', key: 'assessmentYear', width: 12 },
          { header: 'Gross Income', key: 'grossTotalIncome', width: 16 },
          { header: 'Taxable Income', key: 'taxableIncome', width: 16 },
          { header: 'Status', key: 'status', width: 16 },
        ],
        rows,
        total,
      };
    }

    case 'bank-reconciliation': {
      const filter: Record<string, unknown> = {
        office_id: officeId,
        jobType: 'BANK_RECONCILIATION',
        ...clientMatch,
        ...createdAtFilter,
        ...(query.status ? { status: query.status } : {}),
      };
      const [jobs, total] = await Promise.all([
        ReconciliationJob.find(filter).sort({ createdAt: -1 }).skip(skip).limit(query.limit).lean(),
        ReconciliationJob.countDocuments(filter),
      ]);
      const rows = jobs.map((j) => ({
        jobId: String(j._id),
        clientId: String(j.clientId),
        status: j.status,
        exactMatched: j.summary?.exactMatched ?? 0,
        suggestedMatches: j.summary?.suggestedMatches ?? 0,
        unmatchedLeft: j.summary?.unmatchedLeft ?? 0,
        duplicateCandidates: j.summary?.duplicateCandidates ?? 0,
      }));
      return {
        title: 'Bank Reconciliation Summary Report',
        columns: [
          { header: 'Job ID', key: 'jobId', width: 26 },
          { header: 'Client ID', key: 'clientId', width: 26 },
          { header: 'Status', key: 'status', width: 16 },
          { header: 'Exact Match', key: 'exactMatched', width: 14 },
          { header: 'Suggested', key: 'suggestedMatches', width: 12 },
          { header: 'Unmatched', key: 'unmatchedLeft', width: 12 },
          { header: 'Duplicates', key: 'duplicateCandidates', width: 12 },
        ],
        rows,
        total,
      };
    }

    case 'audit-findings': {
      const filter: Record<string, unknown> = {
        office_id: officeId,
        ...clientMatch,
        ...createdAtFilter,
        ...(query.financialYear ? { financialYear: query.financialYear } : {}),
        ...(query.status ? { status: query.status } : {}),
      };
      const [findings, total, wpCount] = await Promise.all([
        AuditFinding.find(filter).sort({ createdAt: -1 }).skip(skip).limit(query.limit).lean(),
        AuditFinding.countDocuments(filter),
        AuditWorkingPaper.countDocuments({ office_id: officeId, ...clientMatch }),
      ]);
      const rows = findings.map((f) => ({
        title: f.title,
        category: f.category,
        riskLevel: f.riskLevel,
        status: f.status,
        financialYear: f.financialYear,
        workingPapersInScope: wpCount,
      }));
      return {
        title: 'Audit Findings & Working Paper Report',
        columns: [
          { header: 'Finding Title', key: 'title', width: 38 },
          { header: 'Category', key: 'category', width: 22 },
          { header: 'Risk Level', key: 'riskLevel', width: 12 },
          { header: 'Status', key: 'status', width: 16 },
          { header: 'FY', key: 'financialYear', width: 12 },
        ],
        rows,
        total,
      };
    }

    case 'activity-logs': {
      const filter: Record<string, unknown> = {
        office_id: officeId,
        ...createdAtFilter,
      };
      if (req.auth!.role === 'EMPLOYEE') {
        filter.actorUserId = req.auth!.userId;
      } else if (query.employeeId) {
        filter.actorUserId = new mongoose.Types.ObjectId(query.employeeId);
      }

      const [logs, total] = await Promise.all([
        AuditLog.find(filter).sort({ createdAt: -1 }).skip(skip).limit(query.limit).lean(),
        AuditLog.countDocuments(filter),
      ]);
      const rows = logs.map((l) => ({
        action: l.action,
        targetType: l.targetType,
        actorRole: l.actorRole || '',
        status: l.status,
        createdAt: new Date(l.createdAt).toISOString(),
      }));
      return {
        title: 'Office Activity & Audit Log Report',
        columns: [
          { header: 'Action', key: 'action', width: 28 },
          { header: 'Target Type', key: 'targetType', width: 20 },
          { header: 'Actor Role', key: 'actorRole', width: 14 },
          { header: 'Status', key: 'status', width: 12 },
          { header: 'Timestamp', key: 'createdAt', width: 26 },
        ],
        rows,
        total,
      };
    }

    default:
      throw new NotFoundError('Unknown report type');
  }
}

reportsRouter.get(
  '/:reportType',
  requirePermission('reports.view'),
  validate({ params: reportParamSchema, query: reportQuerySchema }),
  async (req, res, next) => {
    try {
      const reportType = req.params.reportType as ReportType;
      const query = req.query as unknown as z.infer<typeof reportQuerySchema>;
      const result = await buildReportData(req, reportType, query);

      res.json({
        reportType,
        title: result.title,
        columns: result.columns,
        rows: result.rows,
        pagination: {
          page: query.page,
          limit: query.limit,
          total: result.total,
          totalPages: Math.ceil(result.total / query.limit),
        },
      });
    } catch (err) {
      next(err);
    }
  },
);

reportsRouter.get(
  '/:reportType/export',
  validate({ params: reportParamSchema, query: reportQuerySchema }),
  (req, res, next) => {
    if (req.auth?.role === 'CA_OWNER') {
      next();
      return;
    }
    requirePermission('reports.export')(req, res, next);
  },
  async (req, res, next) => {
    try {
      const reportType = req.params.reportType as ReportType;
      const query = req.query as unknown as z.infer<typeof reportQuerySchema>;
      const result = await buildReportData(req, reportType, { ...query, page: 1, limit: 100 });
      const format = query.format === 'pdf' ? 'pdf' : 'xlsx';

      await recordAuditLog({
        officeId: req.auth!.officeId,
        actorUserId: req.auth!.userId,
        actorRole: req.auth!.role,
        action: 'REPORT_EXPORTED',
        targetType: 'Report',
        targetId: `${reportType}:${format}`,
        ipAddress: req.ip,
      });

      if (format === 'pdf') {
        const buf = await buildPdfReportBuffer({
          title: result.title,
          subtitle: `Total Rows in Scope: ${result.total}`,
          sections: [
            {
              heading: 'Report Records',
              lines: result.rows.map((row) =>
                result.columns.map((c) => `${c.header}: ${String((row as Record<string, unknown>)[c.key] ?? '')}`).join(' | '),
              ),
            },
          ],
          disclaimer:
            'Report generated strictly within verified office and assigned-client authorization scope.',
        });
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', `attachment; filename="${reportType}.pdf"`);
        res.send(buf);
      } else {
        const buf = await buildExcelWorkbookBuffer([
          {
            name: result.title,
            columns: result.columns,
            rows: result.rows as Array<Record<string, unknown>>,
          },
        ]);
        res.setHeader(
          'Content-Type',
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        );
        res.setHeader('Content-Disposition', `attachment; filename="${reportType}.xlsx"`);
        res.send(buf);
      }
    } catch (err) {
      next(err);
    }
  },
);
