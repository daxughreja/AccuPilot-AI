import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import mongoose from 'mongoose';
import { z } from 'zod';
import {
  authenticate,
  requireOfficeMember,
  verifyClientAccessForId,
} from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import { EmployeeAssignment } from '../models/index.js';
import {
  getAiProviderStatus,
  runScopedAiAssistantQuery,
} from '../services/aiAssistantService.js';
import { recordAuditLog } from '../services/auditLogService.js';
import { ForbiddenError } from '../utils/errors.js';

export const aiAssistantRouter = Router();

aiAssistantRouter.use(authenticate, requireOfficeMember);

const aiQueryLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: process.env.NODE_ENV === 'test' ? 100 : 20,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => (req.auth ? `${req.auth.officeId}:${req.auth.userId}` : req.ip || 'anon'),
  message: {
    error: {
      code: 'AI_RATE_LIMIT_EXCEEDED',
      message: 'Too many AI assistant requests. Please wait a minute before querying again.',
    },
  },
});

const querySchema = z
  .object({
    prompt: z.string().min(2).max(2000),
    clientId: z
      .string()
      .refine((v) => mongoose.isValidObjectId(v), 'Invalid clientId')
      .optional(),
  })
  .strict();

aiAssistantRouter.get('/status', (req, res, next) => {
  try {
    if (req.auth!.role === 'CLIENT') {
      throw new ForbiddenError('AI Assistant is available for office staff only');
    }
    res.json(getAiProviderStatus());
  } catch (err) {
    next(err);
  }
});

aiAssistantRouter.post('/query', aiQueryLimiter, validate({ body: querySchema }), async (req, res, next) => {
  try {
    if (req.auth!.role === 'CLIENT') {
      throw new ForbiddenError('AI Assistant is available for office staff only');
    }

    if (req.auth!.role === 'EMPLOYEE' && req.auth!.permissions.length === 0) {
      throw new ForbiddenError('No office module permissions granted');
    }

    let requestedClientId: mongoose.Types.ObjectId | undefined;
    let allowedClientIds: mongoose.Types.ObjectId[] | null = null;

    if (req.body.clientId) {
      // Strictly verify office membership & employee client assignment BEFORE retrieving any context
      await verifyClientAccessForId(req, req.body.clientId);
      requestedClientId = new mongoose.Types.ObjectId(req.body.clientId);
    } else if (req.auth!.role === 'EMPLOYEE') {
      const assignments = await EmployeeAssignment.find({
        office_id: req.auth!.officeId,
        employeeUserId: req.auth!.userId,
        isActive: true,
      }).select('clientId');
      allowedClientIds = assignments.map((a) => a.clientId);
    }

    const result = await runScopedAiAssistantQuery({
      officeId: req.auth!.officeId!,
      role: req.auth!.role!,
      permissions: req.auth!.permissions,
      allowedClientIds,
      requestedClientId,
      prompt: req.body.prompt,
    });

    if (!result.configured) {
      res.status(503).json({
        error: {
          code: 'AI_PROVIDER_NOT_CONFIGURED',
          message: result.status.message,
        },
        status: result.status,
      });
      return;
    }

    await recordAuditLog({
      officeId: req.auth!.officeId,
      actorUserId: req.auth!.userId,
      actorRole: req.auth!.role,
      action: 'AI_ASSISTANT_QUERY',
      targetType: 'AiAssistant',
      targetId: req.body.clientId || 'OFFICE_SCOPE',
      ipAddress: req.ip,
    });

    res.json(result);
  } catch (err) {
    next(err);
  }
});
