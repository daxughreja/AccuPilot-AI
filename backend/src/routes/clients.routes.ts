import { Router } from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import {
  authenticate,
  requireClientAccess,
  requireOfficeMember,
  requireOwner,
  requirePermission,
} from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import { Client, DocumentRecord, EmployeeAssignment, Membership, User } from '../models/index.js';
import { recordAuditLog } from '../services/auditLogService.js';
import {
  assertSubscriptionAllowsClientAdd,
  requireWritableSubscriptionMiddleware,
} from '../services/subscriptionService.js';
import {
  decryptSensitiveField,
  encryptSensitiveField,
  hashPassword,
  maskBankAccount,
  maskPan,
  sha256,
} from '../utils/crypto.js';
import { ConflictError, ForbiddenError } from '../utils/errors.js';

export const clientsRouter = Router();

clientsRouter.use(authenticate, requireOfficeMember, requireWritableSubscriptionMiddleware);

const createClientSchema = z
  .object({
    clientName: z.string().min(2).max(140),
    businessName: z.string().min(2).max(180),
    entityType: z.enum([
      'INDIVIDUAL',
      'BUSINESS',
      'PROPRIETORSHIP',
      'PARTNERSHIP',
      'LLP',
      'PRIVATE_LIMITED',
      'OTHER',
    ]),
    email: z.string().email().optional(),
    phone: z.string().max(30).optional(),
    address: z.string().max(400).optional(),
    pan: z.string().min(5).max(16).optional(),
    gstin: z.string().max(15).optional(),
    financialYear: z.string().max(20).optional(),
    category: z.string().max(80).optional(),
    notes: z.string().max(2000).optional(),
    bankAccountNumber: z.string().max(32).optional(),
  })
  .strict();

const updateClientSchema = createClientSchema.partial().strict();

const clientIdParam = z.object({
  clientId: z.string().refine((v) => mongoose.isValidObjectId(v), 'Invalid clientId'),
});

const portalInviteSchema = z
  .object({
    email: z.string().email(),
    password: z.string().min(8).max(128),
    fullName: z.string().min(2).max(120).optional(),
  })
  .strict();

const listClientsQuerySchema = z
  .object({
    search: z.string().max(120).optional(),
    entityType: z
      .enum([
        'INDIVIDUAL',
        'BUSINESS',
        'PROPRIETORSHIP',
        'PARTNERSHIP',
        'LLP',
        'PRIVATE_LIMITED',
        'OTHER',
      ])
      .optional(),
    status: z.enum(['ACTIVE', 'ARCHIVED', 'ALL']).default('ACTIVE'),
    financialYear: z.string().max(20).optional(),
    category: z.string().max(80).optional(),
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(20),
  })
  .strict();

const clientAssignmentsSchema = z
  .object({
    employeeIds: z.array(
      z.string().refine((v) => mongoose.isValidObjectId(v), 'Invalid employeeId'),
    ),
  })
  .strict();

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function serializeClient(doc: Record<string, unknown>) {
  return {
    id: String(doc._id),
    office_id: String(doc.office_id),
    clientName: doc.clientName,
    businessName: doc.businessName,
    entityType: doc.entityType,
    email: doc.email,
    phone: doc.phone,
    address: doc.address,
    panMasked: doc.panMasked,
    gstin: doc.gstin,
    financialYear: doc.financialYear,
    category: doc.category,
    status: doc.status,
    bankAccountMasked: doc.bankAccountMasked,
    portalUserId: doc.portalUserId ? String(doc.portalUserId) : undefined,
    notes: doc.notes,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

clientsRouter.get('/', validate({ query: listClientsQuerySchema }), async (req, res, next) => {
  try {
    const query = req.query as unknown as z.infer<typeof listClientsQuerySchema>;
    const filter: Record<string, unknown> = { office_id: req.auth!.officeId };

    if (query.status !== 'ALL') {
      filter.status = query.status;
    }
    if (query.entityType) {
      filter.entityType = query.entityType;
    }
    if (query.financialYear) {
      filter.financialYear = query.financialYear;
    }
    if (query.category) {
      filter.category = query.category;
    }
    if (query.search && query.search.trim()) {
      const safeRegex = new RegExp(escapeRegex(query.search.trim()), 'i');
      filter.$or = [
        { clientName: safeRegex },
        { businessName: safeRegex },
        { gstin: safeRegex },
        { email: safeRegex },
        { category: safeRegex },
      ];
    }

    if (req.auth!.role === 'CLIENT') {
      if (!req.auth!.clientId) {
        res.json({
          clients: [],
          pagination: { page: query.page, limit: query.limit, total: 0, totalPages: 0 },
        });
        return;
      }
      filter._id = req.auth!.clientId;
    } else if (req.auth!.role === 'EMPLOYEE') {
      if (!req.auth!.permissions.includes('clients.view')) {
        throw new ForbiddenError('Missing clients.view permission');
      }
      const assignments = await EmployeeAssignment.find({
        office_id: req.auth!.officeId,
        employeeUserId: req.auth!.userId,
        isActive: true,
      }).select('clientId');
      filter._id = { $in: assignments.map((a) => a.clientId) };
    }

    const skip = (query.page - 1) * query.limit;
    const [docs, total] = await Promise.all([
      Client.find(filter).sort({ createdAt: -1 }).skip(skip).limit(query.limit).lean(),
      Client.countDocuments(filter),
    ]);

    const clientIds = docs.map((d) => d._id);
    const activeAssignments =
      clientIds.length > 0 && req.auth!.role !== 'CLIENT'
        ? await EmployeeAssignment.find({
            office_id: req.auth!.officeId,
            clientId: { $in: clientIds },
            isActive: true,
          })
            .populate('employeeUserId', 'fullName email')
            .lean()
        : [];

    const assignedMap = new Map<string, Array<{ id: string; fullName: string; email: string }>>();
    for (const a of activeAssignments) {
      const emp = a.employeeUserId as unknown as {
        _id?: mongoose.Types.ObjectId;
        fullName?: string;
        email?: string;
      } | null;
      if (!emp?._id) continue;
      const key = String(a.clientId);
      const list = assignedMap.get(key) || [];
      list.push({
        id: String(emp._id),
        fullName: emp.fullName || '',
        email: emp.email || '',
      });
      assignedMap.set(key, list);
    }

    res.json({
      clients: docs.map((d) => ({
        ...serializeClient(d as unknown as Record<string, unknown>),
        assignedEmployees: assignedMap.get(String(d._id)) || [],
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

clientsRouter.post('/', requirePermission('clients.create'), validate({ body: createClientSchema }), async (req, res, next) => {
  try {
    await assertSubscriptionAllowsClientAdd(req.auth!.officeId!);
    const panNormalized = req.body.pan ? req.body.pan.trim().toUpperCase() : undefined;
    const bankNormalized = req.body.bankAccountNumber?.trim();

    const client = await Client.create({
      office_id: req.auth!.officeId,
      clientName: req.body.clientName.trim(),
      businessName: req.body.businessName.trim(),
      entityType: req.body.entityType,
      email: req.body.email,
      phone: req.body.phone,
      address: req.body.address,
      panEncrypted: panNormalized ? encryptSensitiveField(panNormalized) : undefined,
      panHash: panNormalized ? sha256(panNormalized) : undefined,
      panMasked: maskPan(panNormalized),
      gstin: req.body.gstin,
      financialYear: req.body.financialYear || '2025-26',
      category: req.body.category,
      notes: req.body.notes,
      bankDetailsEncrypted: bankNormalized ? encryptSensitiveField(bankNormalized) : undefined,
      bankAccountMasked: maskBankAccount(bankNormalized),
      createdByUserId: req.auth!.userId,
    });

    // If an employee with clients.create creates a client, auto-assign it to them
    if (req.auth!.role === 'EMPLOYEE') {
      await EmployeeAssignment.create({
        office_id: req.auth!.officeId,
        employeeUserId: req.auth!.userId,
        clientId: client._id,
        assignedByUserId: req.auth!.userId,
        isActive: true,
      });
    }

    await recordAuditLog({
      officeId: req.auth!.officeId,
      actorUserId: req.auth!.userId,
      actorRole: req.auth!.role,
      action: 'CLIENT_CREATED',
      targetType: 'Client',
      targetId: String(client._id),
      ipAddress: req.ip,
    });

    res.status(201).json({ client: serializeClient(client.toObject() as unknown as Record<string, unknown>) });
  } catch (err) {
    next(err);
  }
});

clientsRouter.get(
  '/:clientId',
  validate({ params: clientIdParam }),
  (req, res, next) => {
    if (req.auth?.role === 'CLIENT') {
      next();
      return;
    }
    requirePermission('clients.view')(req, res, next);
  },
  requireClientAccess('clientId'),
  (req, res) => {
    res.json({
      client: serializeClient(req.clientDoc!.toObject() as unknown as Record<string, unknown>),
    });
  },
);

clientsRouter.patch(
  '/:clientId',
  validate({ params: clientIdParam, body: updateClientSchema }),
  requirePermission('clients.edit'),
  requireClientAccess('clientId'),
  async (req, res, next) => {
    try {
      const client = req.clientDoc!;
      const allowedFields = [
        'clientName',
        'businessName',
        'entityType',
        'email',
        'phone',
        'address',
        'gstin',
        'financialYear',
        'category',
        'notes',
      ] as const;

      for (const field of allowedFields) {
        if (req.body[field] !== undefined) {
          (client as unknown as Record<string, unknown>)[field] = req.body[field];
        }
      }

      if (req.body.pan !== undefined) {
        const panNorm = req.body.pan.trim().toUpperCase();
        client.panEncrypted = encryptSensitiveField(panNorm);
        client.panHash = sha256(panNorm);
        client.panMasked = maskPan(panNorm);
      }

      if (req.body.bankAccountNumber !== undefined) {
        const bankNorm = req.body.bankAccountNumber.trim();
        client.bankDetailsEncrypted = encryptSensitiveField(bankNorm);
        client.bankAccountMasked = maskBankAccount(bankNorm);
      }

      await client.save();

      await recordAuditLog({
        officeId: req.auth!.officeId,
        actorUserId: req.auth!.userId,
        actorRole: req.auth!.role,
        action: 'CLIENT_UPDATED',
        targetType: 'Client',
        targetId: String(client._id),
        ipAddress: req.ip,
      });

      res.json({
        client: serializeClient(client.toObject() as unknown as Record<string, unknown>),
      });
    } catch (err) {
      next(err);
    }
  },
);

clientsRouter.delete(
  '/:clientId',
  validate({ params: clientIdParam }),
  requirePermission('clients.delete'),
  requireClientAccess('clientId'),
  async (req, res, next) => {
    try {
      const client = req.clientDoc!;
      client.status = 'ARCHIVED';
      await client.save();

      await recordAuditLog({
        officeId: req.auth!.officeId,
        actorUserId: req.auth!.userId,
        actorRole: req.auth!.role,
        action: 'CLIENT_ARCHIVED',
        targetType: 'Client',
        targetId: String(client._id),
        ipAddress: req.ip,
      });

      res.json({ message: 'Client archived' });
    } catch (err) {
      next(err);
    }
  },
);

clientsRouter.post(
  '/:clientId/restore',
  validate({ params: clientIdParam }),
  requirePermission('clients.delete'),
  requireClientAccess('clientId'),
  async (req, res, next) => {
    try {
      const client = req.clientDoc!;
      client.status = 'ACTIVE';
      await client.save();

      await recordAuditLog({
        officeId: req.auth!.officeId,
        actorUserId: req.auth!.userId,
        actorRole: req.auth!.role,
        action: 'CLIENT_RESTORED',
        targetType: 'Client',
        targetId: String(client._id),
        ipAddress: req.ip,
      });

      res.json({
        client: serializeClient(client.toObject() as unknown as Record<string, unknown>),
      });
    } catch (err) {
      next(err);
    }
  },
);

clientsRouter.put(
  '/:clientId/assignments',
  validate({ params: clientIdParam, body: clientAssignmentsSchema }),
  requireOwner,
  requireClientAccess('clientId'),
  async (req, res, next) => {
    try {
      const client = req.clientDoc!;
      const uniqueEmployeeIds = Array.from(new Set(req.body.employeeIds as string[])).map(
        (id) => new mongoose.Types.ObjectId(id),
      );

      if (uniqueEmployeeIds.length > 0) {
        const validCount = await Membership.countDocuments({
          office_id: req.auth!.officeId,
          userId: { $in: uniqueEmployeeIds },
          role: 'EMPLOYEE',
        });
        if (validCount !== uniqueEmployeeIds.length) {
          throw new ForbiddenError('All assigned employees must belong to this office');
        }
      }

      await EmployeeAssignment.updateMany(
        {
          office_id: req.auth!.officeId,
          clientId: client._id,
          employeeUserId: { $nin: uniqueEmployeeIds },
          isActive: true,
        },
        { $set: { isActive: false } },
      );

      for (const empId of uniqueEmployeeIds) {
        await EmployeeAssignment.findOneAndUpdate(
          { office_id: req.auth!.officeId, employeeUserId: empId, clientId: client._id },
          { $set: { isActive: true, assignedByUserId: req.auth!.userId } },
          { upsert: true },
        );
      }

      await recordAuditLog({
        officeId: req.auth!.officeId,
        actorUserId: req.auth!.userId,
        actorRole: req.auth!.role,
        action: 'CLIENT_ASSIGNMENTS_UPDATED',
        targetType: 'Client',
        targetId: String(client._id),
        details: { employeeIds: uniqueEmployeeIds.map(String) },
        ipAddress: req.ip,
      });

      res.json({ employeeIds: uniqueEmployeeIds.map(String) });
    } catch (err) {
      next(err);
    }
  },
);

clientsRouter.get(
  '/:clientId/summary',
  validate({ params: clientIdParam }),
  (req, res, next) => {
    if (req.auth?.role === 'CLIENT') {
      next();
      return;
    }
    requirePermission('clients.view')(req, res, next);
  },
  requireClientAccess('clientId'),
  async (req, res, next) => {
    try {
      const client = req.clientDoc!;
      const [documentsCount, assignments] = await Promise.all([
        DocumentRecord.countDocuments({
          office_id: req.auth!.officeId,
          clientId: client._id,
          status: { $ne: 'ARCHIVED' },
        }),
        req.auth!.role === 'CLIENT'
          ? Promise.resolve([])
          : EmployeeAssignment.find({
              office_id: req.auth!.officeId,
              clientId: client._id,
              isActive: true,
            })
              .populate('employeeUserId', 'fullName email')
              .lean(),
      ]);

      res.json({
        client: serializeClient(client.toObject() as unknown as Record<string, unknown>),
        documentsCount,
        assignedEmployees: assignments
          .map((a) => {
            const emp = a.employeeUserId as unknown as {
              _id?: mongoose.Types.ObjectId;
              fullName?: string;
              email?: string;
            } | null;
            return emp?._id
              ? { id: String(emp._id), fullName: emp.fullName || '', email: emp.email || '' }
              : null;
          })
          .filter(Boolean),
      });
    } catch (err) {
      next(err);
    }
  },
);

clientsRouter.post(
  '/:clientId/reveal-sensitive',
  validate({ params: clientIdParam }),
  requireOwner,
  requireClientAccess('clientId'),
  async (req, res, next) => {
    try {
      const fullClient = await Client.findOne({
        _id: req.clientDoc!._id,
        office_id: req.auth!.officeId,
      }).select('+panEncrypted +bankDetailsEncrypted');

      if (!fullClient) {
        res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Client not found' } });
        return;
      }

      await recordAuditLog({
        officeId: req.auth!.officeId,
        actorUserId: req.auth!.userId,
        actorRole: req.auth!.role,
        action: 'SENSITIVE_FIELD_REVEAL',
        targetType: 'Client',
        targetId: String(fullClient._id),
        ipAddress: req.ip,
      });

      res.json({
        pan: fullClient.panEncrypted ? decryptSensitiveField(fullClient.panEncrypted) : null,
        bankAccountNumber: fullClient.bankDetailsEncrypted
          ? decryptSensitiveField(fullClient.bankDetailsEncrypted)
          : null,
      });
    } catch (err) {
      next(err);
    }
  },
);

clientsRouter.post(
  '/:clientId/portal-access',
  validate({ params: clientIdParam, body: portalInviteSchema }),
  requireOwner,
  requireClientAccess('clientId'),
  async (req, res, next) => {
    try {
      const client = req.clientDoc!;
      const email = req.body.email.trim().toLowerCase();
      const existing = await User.findOne({ email });
      if (existing) {
        throw new ConflictError('Email is already registered');
      }

      const passwordHash = await hashPassword(req.body.password);
      const portalUser = await User.create({
        email,
        passwordHash,
        fullName: req.body.fullName?.trim() || client.clientName,
        userType: 'CLIENT',
        isActive: true,
        emailVerified: true,
        sessionVersion: 1,
      });

      await Membership.create({
        office_id: req.auth!.officeId,
        userId: portalUser._id,
        role: 'CLIENT',
        permissions: [],
        status: 'ACTIVE',
        clientId: client._id,
        invitedByUserId: req.auth!.userId,
      });

      client.portalUserId = portalUser._id as mongoose.Types.ObjectId;
      await client.save();

      await recordAuditLog({
        officeId: req.auth!.officeId,
        actorUserId: req.auth!.userId,
        actorRole: req.auth!.role,
        action: 'CLIENT_PORTAL_CREATED',
        targetType: 'Client',
        targetId: String(client._id),
        details: { portalUserId: String(portalUser._id) },
        ipAddress: req.ip,
      });

      res.status(201).json({
        portalUser: {
          id: String(portalUser._id),
          email: portalUser.email,
          clientId: String(client._id),
        },
      });
    } catch (err) {
      next(err);
    }
  },
);
