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
import { Client, EmployeeAssignment, Membership, User } from '../models/index.js';
import { recordAuditLog } from '../services/auditLogService.js';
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

clientsRouter.use(authenticate, requireOfficeMember);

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

clientsRouter.get('/', async (req, res, next) => {
  try {
    const filter: Record<string, unknown> = { office_id: req.auth!.officeId };

    if (req.auth!.role === 'CLIENT') {
      if (!req.auth!.clientId) {
        res.json({ clients: [] });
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

    const docs = await Client.find(filter).sort({ createdAt: -1 }).lean();
    res.json({ clients: docs.map((d) => serializeClient(d as unknown as Record<string, unknown>)) });
  } catch (err) {
    next(err);
  }
});

clientsRouter.post('/', requirePermission('clients.create'), validate({ body: createClientSchema }), async (req, res, next) => {
  try {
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
