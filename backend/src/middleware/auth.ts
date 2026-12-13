import type { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import type { PermissionKey, UserType } from '@accupilot/shared';
import { env } from '../config/env.js';
import {
  Client,
  EmployeeAssignment,
  Membership,
  Office,
  User,
  type IClient,
} from '../models/index.js';
import { recordAuditLog } from '../services/auditLogService.js';
import { ForbiddenError, NotFoundError, UnauthorizedError } from '../utils/errors.js';

export interface AuthContext {
  userId: mongoose.Types.ObjectId;
  email: string;
  userType: UserType;
  officeId?: mongoose.Types.ObjectId;
  role?: 'CA_OWNER' | 'EMPLOYEE' | 'CLIENT';
  permissions: PermissionKey[];
  clientId?: mongoose.Types.ObjectId;
}

declare global {
  namespace Express {
    interface Request {
      auth?: AuthContext;
      clientDoc?: IClient;
    }
  }
}

interface AccessJwtPayload {
  sub: string;
  sv: number;
  typ: UserType;
}

export async function authenticate(
  req: Request,
  _res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const authHeader = req.headers.authorization;
    let token: string | undefined;
    if (authHeader && authHeader.startsWith('Bearer ')) {
      token = authHeader.slice(7).trim();
    } else if (typeof req.cookies?.accessToken === 'string') {
      token = req.cookies.accessToken;
    }

    if (!token) {
      throw new UnauthorizedError('Missing authentication token');
    }

    let payload: AccessJwtPayload;
    try {
      payload = jwt.verify(token, env.JWT_ACCESS_SECRET) as AccessJwtPayload;
    } catch {
      throw new UnauthorizedError('Invalid or expired authentication token');
    }

    if (!payload.sub || !mongoose.isValidObjectId(payload.sub)) {
      throw new UnauthorizedError('Invalid token subject');
    }

    const user = await User.findById(payload.sub);
    if (!user || !user.isActive) {
      throw new UnauthorizedError('Account is inactive or not found');
    }

    if (user.sessionVersion !== payload.sv) {
      throw new UnauthorizedError('Session has been invalidated');
    }

    if (user.userType === 'SUPER_ADMIN') {
      req.auth = {
        userId: user._id as mongoose.Types.ObjectId,
        email: user.email,
        userType: 'SUPER_ADMIN',
        permissions: [],
      };
      next();
      return;
    }

    const requestedOfficeHeader = req.headers['x-office-id'];
    const membershipFilter: Record<string, unknown> = {
      userId: user._id,
      status: 'ACTIVE',
    };

    if (typeof requestedOfficeHeader === 'string' && requestedOfficeHeader.trim()) {
      if (!mongoose.isValidObjectId(requestedOfficeHeader)) {
        throw new ForbiddenError('Invalid office context');
      }
      membershipFilter.office_id = new mongoose.Types.ObjectId(requestedOfficeHeader);
    }

    const membership = await Membership.findOne(membershipFilter);
    if (!membership) {
      throw new ForbiddenError('No active office membership found');
    }

    const office = await Office.findById(membership.office_id);
    if (!office || office.status !== 'ACTIVE') {
      throw new ForbiddenError('Office account is not active');
    }

    req.auth = {
      userId: user._id as mongoose.Types.ObjectId,
      email: user.email,
      userType: user.userType,
      officeId: membership.office_id,
      role: membership.role,
      permissions: membership.permissions,
      clientId: membership.clientId,
    };

    next();
  } catch (err) {
    next(err);
  }
}

export function requireOfficeMember(req: Request, _res: Response, next: NextFunction): void {
  if (!req.auth) {
    next(new UnauthorizedError());
    return;
  }
  if (req.auth.userType === 'SUPER_ADMIN' || !req.auth.officeId || !req.auth.role) {
    void recordAuditLog({
      actorUserId: req.auth.userId,
      actorRole: req.auth.userType,
      action: 'TENANT_BOUNDARY_DENIED',
      targetType: 'OfficeResource',
      status: 'DENIED',
      details: { path: req.originalUrl },
      ipAddress: req.ip,
      userAgent: req.get('user-agent'),
    });
    next(new ForbiddenError('Office membership required; platform admins cannot directly access office financial data'));
    return;
  }
  next();
}

export function requireOwner(req: Request, _res: Response, next: NextFunction): void {
  if (!req.auth) {
    next(new UnauthorizedError());
    return;
  }
  if (!req.auth.officeId || req.auth.role !== 'CA_OWNER' || req.auth.userType !== 'CA_OWNER') {
    next(new ForbiddenError('CA Office Owner privileges required'));
    return;
  }
  next();
}

export function requireSuperAdmin(req: Request, _res: Response, next: NextFunction): void {
  if (!req.auth) {
    next(new UnauthorizedError());
    return;
  }
  if (req.auth.userType !== 'SUPER_ADMIN') {
    next(new ForbiddenError('Super Admin privileges required'));
    return;
  }
  next();
}

export function requirePermission(...required: PermissionKey[]) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.auth) {
      next(new UnauthorizedError());
      return;
    }
    if (!req.auth.officeId || !req.auth.role || req.auth.userType === 'SUPER_ADMIN') {
      next(new ForbiddenError('Office membership required'));
      return;
    }
    if (req.auth.role === 'CA_OWNER') {
      next();
      return;
    }
    if (req.auth.role === 'CLIENT') {
      next(new ForbiddenError('Insufficient permissions for client portal account'));
      return;
    }
    const granted = new Set(req.auth.permissions);
    const missing = required.filter((perm) => !granted.has(perm));
    if (missing.length > 0) {
      void recordAuditLog({
        officeId: req.auth.officeId,
        actorUserId: req.auth.userId,
        actorRole: req.auth.role,
        action: 'PERMISSION_DENIED',
        targetType: 'Route',
        targetId: req.originalUrl,
        status: 'DENIED',
        details: { missing },
        ipAddress: req.ip,
        userAgent: req.get('user-agent'),
      });
      next(new ForbiddenError('Missing required permission'));
      return;
    }
    next();
  };
}

export async function verifyClientAccessForId(
  req: Request,
  rawClientId: string | undefined,
): Promise<IClient> {
  if (!req.auth || !req.auth.officeId || !req.auth.role) {
    throw new ForbiddenError('Office context required');
  }

  if (!rawClientId || !mongoose.isValidObjectId(rawClientId)) {
    throw new NotFoundError('Client not found');
  }

  const client = await Client.findOne({
    _id: new mongoose.Types.ObjectId(rawClientId),
    office_id: req.auth.officeId,
  });

  if (!client) {
    throw new NotFoundError('Client not found');
  }

  if (req.auth.role === 'CA_OWNER') {
    req.clientDoc = client;
    return client;
  }

  if (req.auth.role === 'EMPLOYEE') {
    const assigned = await EmployeeAssignment.exists({
      office_id: req.auth.officeId,
      employeeUserId: req.auth.userId,
      clientId: client._id,
      isActive: true,
    });
    if (!assigned) {
      await recordAuditLog({
        officeId: req.auth.officeId,
        actorUserId: req.auth.userId,
        actorRole: req.auth.role,
        action: 'CLIENT_ACCESS_DENIED',
        targetType: 'Client',
        targetId: String(client._id),
        status: 'DENIED',
        ipAddress: req.ip,
        userAgent: req.get('user-agent'),
      });
      throw new ForbiddenError('You are not assigned to this client');
    }
    req.clientDoc = client;
    return client;
  }

  if (req.auth.role === 'CLIENT') {
    if (!req.auth.clientId || !req.auth.clientId.equals(client._id as mongoose.Types.ObjectId)) {
      throw new ForbiddenError('Cannot access another client record');
    }
    req.clientDoc = client;
    return client;
  }

  throw new ForbiddenError('Access denied');
}

export function requireClientAccess(paramName = 'clientId') {
  return async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
    try {
      const rawParam = req.params[paramName];
      const rawClientId = Array.isArray(rawParam) ? rawParam[0] : rawParam;
      await verifyClientAccessForId(req, rawClientId);
      next();
    } catch (err) {
      next(err);
    }
  };
}
