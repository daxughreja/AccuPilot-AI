import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import { ALL_PERMISSIONS, type UserType } from '@accupilot/shared';
import { env } from '../config/env.js';
import {
  AuthToken,
  Membership,
  Office,
  PLAN_DEFAULT_LIMITS,
  Session,
  Subscription,
  User,
} from '../models/index.js';
import { recordAuditLog } from './auditLogService.js';
import {
  generateOpaqueToken,
  hashPassword,
  sha256,
  verifyPassword,
} from '../utils/crypto.js';
import { ConflictError, ForbiddenError, UnauthorizedError } from '../utils/errors.js';

function slugifyOfficeName(name: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  const suffix = generateOpaqueToken(3);
  return `${base || 'ca-office'}-${suffix}`;
}

function signAccessToken(userId: string, sessionVersion: number, userType: UserType): string {
  return jwt.sign(
    { sub: userId, sv: sessionVersion, typ: userType },
    env.JWT_ACCESS_SECRET,
    { expiresIn: env.JWT_ACCESS_EXPIRES_IN as jwt.SignOptions['expiresIn'] },
  );
}

export async function createSessionTokens(params: {
  userId: mongoose.Types.ObjectId;
  officeId?: mongoose.Types.ObjectId;
  userType: UserType;
  sessionVersion: number;
  ipAddress?: string;
  userAgent?: string;
}) {
  const accessToken = signAccessToken(
    String(params.userId),
    params.sessionVersion,
    params.userType,
  );
  const rawRefresh = generateOpaqueToken(40);
  const expiresAt = new Date(
    Date.now() + env.JWT_REFRESH_EXPIRES_DAYS * 24 * 60 * 60 * 1000,
  );

  await Session.create({
    userId: params.userId,
    office_id: params.officeId,
    refreshTokenHash: sha256(rawRefresh),
    sessionVersion: params.sessionVersion,
    expiresAt,
    ipAddress: params.ipAddress,
    userAgent: params.userAgent,
  });

  return { accessToken, refreshToken: rawRefresh, expiresAt };
}

export interface RegisterOfficeInput {
  officeName: string;
  caName: string;
  email: string;
  password: string;
  phone?: string;
  address?: string;
  financialYear?: string;
  timezone?: string;
  ipAddress?: string;
  userAgent?: string;
}

export async function registerCaOffice(input: RegisterOfficeInput) {
  const email = input.email.trim().toLowerCase();
  const existingUser = await User.findOne({ email });
  if (existingUser) {
    throw new ConflictError('An account with this email already exists');
  }

  const passwordHash = await hashPassword(input.password);
  const user = await User.create({
    email,
    passwordHash,
    fullName: input.caName.trim(),
    phone: input.phone,
    userType: 'CA_OWNER',
    isActive: true,
    emailVerified: false,
    sessionVersion: 1,
  });

  let office;
  try {
    office = await Office.create({
      name: input.officeName.trim(),
      slug: slugifyOfficeName(input.officeName),
      caName: input.caName.trim(),
      email,
      phone: input.phone,
      address: input.address,
      financialYear: input.financialYear || '2025-26',
      timezone: input.timezone || 'Asia/Kolkata',
      status: 'ACTIVE',
      ownerUserId: user._id,
    });

    await Membership.create({
      office_id: office._id,
      userId: user._id,
      role: 'CA_OWNER',
      permissions: [...ALL_PERMISSIONS],
      status: 'ACTIVE',
      designation: 'Managing Partner / CA Owner',
    });

    await Subscription.create({
      office_id: office._id,
      plan: 'FREE',
      status: 'TRIAL',
      limits: PLAN_DEFAULT_LIMITS.FREE,
      trialEndsAt: new Date(Date.now() + 14 * 24 * 60 * 60 * 1000),
    });

    const verificationToken = generateOpaqueToken(32);
    await AuthToken.create({
      userId: user._id,
      email,
      office_id: office._id,
      type: 'EMAIL_VERIFY',
      tokenHash: sha256(verificationToken),
      expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
    });

    const tokens = await createSessionTokens({
      userId: user._id as mongoose.Types.ObjectId,
      officeId: office._id as mongoose.Types.ObjectId,
      userType: 'CA_OWNER',
      sessionVersion: user.sessionVersion,
      ipAddress: input.ipAddress,
      userAgent: input.userAgent,
    });

    await recordAuditLog({
      officeId: office._id as mongoose.Types.ObjectId,
      actorUserId: user._id as mongoose.Types.ObjectId,
      actorRole: 'CA_OWNER',
      action: 'OFFICE_REGISTERED',
      targetType: 'Office',
      targetId: String(office._id),
      ipAddress: input.ipAddress,
      userAgent: input.userAgent,
    });

    return {
      user: {
        id: String(user._id),
        email: user.email,
        fullName: user.fullName,
        userType: user.userType,
        emailVerified: user.emailVerified,
      },
      office: {
        id: String(office._id),
        name: office.name,
        slug: office.slug,
        caName: office.caName,
        financialYear: office.financialYear,
        timezone: office.timezone,
        status: office.status,
      },
      ...tokens,
      // Returned in test/dev helper only; never exposed when email provider sends it in prod
      ...(env.NODE_ENV !== 'production' ? { verificationToken } : {}),
    };
  } catch (err) {
    await User.deleteOne({ _id: user._id }).catch(() => undefined);
    if (office) {
      await Membership.deleteMany({ office_id: office._id }).catch(() => undefined);
      await Subscription.deleteMany({ office_id: office._id }).catch(() => undefined);
      await Office.deleteOne({ _id: office._id }).catch(() => undefined);
    }
    throw err;
  }
}

export async function loginUser(params: {
  email: string;
  password: string;
  ipAddress?: string;
  userAgent?: string;
}) {
  const email = params.email.trim().toLowerCase();
  const user = await User.findOne({ email }).select('+passwordHash');

  if (!user) {
    throw new UnauthorizedError('Invalid email or password');
  }

  const valid = await verifyPassword(params.password, user.passwordHash);
  if (!valid) {
    await recordAuditLog({
      actorUserId: user._id as mongoose.Types.ObjectId,
      actorRole: user.userType,
      action: 'LOGIN_FAILED',
      targetType: 'User',
      targetId: String(user._id),
      status: 'DENIED',
      ipAddress: params.ipAddress,
      userAgent: params.userAgent,
    });
    throw new UnauthorizedError('Invalid email or password');
  }

  if (!user.isActive) {
    throw new ForbiddenError('Account has been deactivated');
  }

  let officeId: mongoose.Types.ObjectId | undefined;
  let permissions: string[] = [];
  let clientId: mongoose.Types.ObjectId | undefined;

  if (user.userType !== 'SUPER_ADMIN') {
    const membership = await Membership.findOne({
      userId: user._id,
      status: 'ACTIVE',
    });
    if (!membership) {
      throw new ForbiddenError('No active office membership');
    }
    const office = await Office.findById(membership.office_id);
    if (!office || office.status !== 'ACTIVE') {
      throw new ForbiddenError('Office is suspended or inactive');
    }
    officeId = membership.office_id;
    permissions = membership.permissions;
    clientId = membership.clientId;
  }

  user.lastLoginAt = new Date();
  await user.save();

  const tokens = await createSessionTokens({
    userId: user._id as mongoose.Types.ObjectId,
    officeId,
    userType: user.userType,
    sessionVersion: user.sessionVersion,
    ipAddress: params.ipAddress,
    userAgent: params.userAgent,
  });

  await recordAuditLog({
    officeId,
    actorUserId: user._id as mongoose.Types.ObjectId,
    actorRole: user.userType,
    action: 'LOGIN_SUCCESS',
    targetType: 'User',
    targetId: String(user._id),
    ipAddress: params.ipAddress,
    userAgent: params.userAgent,
  });

  return {
    user: {
      id: String(user._id),
      email: user.email,
      fullName: user.fullName,
      userType: user.userType,
      emailVerified: user.emailVerified,
      officeId: officeId ? String(officeId) : undefined,
      clientId: clientId ? String(clientId) : undefined,
      permissions,
    },
    ...tokens,
  };
}

export async function refreshAuthSession(params: {
  refreshToken: string;
  ipAddress?: string;
  userAgent?: string;
}) {
  const tokenHash = sha256(params.refreshToken);
  const session = await Session.findOne({ refreshTokenHash: tokenHash });

  if (!session) {
    throw new UnauthorizedError('Invalid or expired refresh token');
  }

  // Reuse of an already-revoked refresh token indicates potential token theft:
  // invalidate the user's active session family immediately.
  if (session.revokedAt) {
    await User.updateOne({ _id: session.userId }, { $inc: { sessionVersion: 1 } });
    await Session.updateMany(
      { userId: session.userId, revokedAt: { $exists: false } },
      { $set: { revokedAt: new Date() } },
    );
    await recordAuditLog({
      officeId: session.office_id,
      actorUserId: session.userId,
      action: 'REFRESH_TOKEN_REUSE_DETECTED',
      targetType: 'Session',
      targetId: String(session._id),
      status: 'DENIED',
      ipAddress: params.ipAddress,
      userAgent: params.userAgent,
    });
    throw new UnauthorizedError('Refresh token reuse detected; all sessions revoked');
  }

  if (session.expiresAt < new Date()) {
    throw new UnauthorizedError('Invalid or expired refresh token');
  }

  const user = await User.findById(session.userId);
  if (!user || !user.isActive || user.sessionVersion !== session.sessionVersion) {
    throw new UnauthorizedError('Session is no longer valid');
  }

  if (user.userType !== 'SUPER_ADMIN') {
    const membership = await Membership.findOne({
      userId: user._id,
      office_id: session.office_id,
      status: 'ACTIVE',
    });
    if (!membership) {
      throw new ForbiddenError('Office membership is no longer active');
    }
  }

  // Rotate refresh token
  session.revokedAt = new Date();
  await session.save();

  return createSessionTokens({
    userId: user._id as mongoose.Types.ObjectId,
    officeId: session.office_id,
    userType: user.userType,
    sessionVersion: user.sessionVersion,
    ipAddress: params.ipAddress,
    userAgent: params.userAgent,
  });
}

export async function logoutSession(params: {
  refreshToken?: string;
  userId?: mongoose.Types.ObjectId;
}) {
  if (params.refreshToken) {
    await Session.updateOne(
      { refreshTokenHash: sha256(params.refreshToken), revokedAt: { $exists: false } },
      { $set: { revokedAt: new Date() } },
    );
  }
  if (params.userId) {
    await recordAuditLog({
      actorUserId: params.userId,
      action: 'LOGOUT',
      targetType: 'User',
      targetId: String(params.userId),
    });
  }
}

export async function verifyEmailToken(rawToken: string) {
  const tokenDoc = await AuthToken.findOne({
    tokenHash: sha256(rawToken),
    type: 'EMAIL_VERIFY',
    usedAt: { $exists: false },
    expiresAt: { $gt: new Date() },
  });

  if (!tokenDoc || !tokenDoc.userId) {
    throw new UnauthorizedError('Invalid or expired verification token');
  }

  await User.updateOne({ _id: tokenDoc.userId }, { $set: { emailVerified: true } });
  tokenDoc.usedAt = new Date();
  await tokenDoc.save();
}

export async function requestPasswordReset(emailInput: string) {
  const email = emailInput.trim().toLowerCase();
  const user = await User.findOne({ email });
  if (!user || !user.isActive) {
    return { issued: false };
  }

  const rawToken = generateOpaqueToken(32);
  await AuthToken.create({
    userId: user._id,
    email: user.email,
    type: 'PASSWORD_RESET',
    tokenHash: sha256(rawToken),
    expiresAt: new Date(Date.now() + 60 * 60 * 1000),
  });

  await recordAuditLog({
    actorUserId: user._id as mongoose.Types.ObjectId,
    actorRole: user.userType,
    action: 'PASSWORD_RESET_REQUESTED',
    targetType: 'User',
    targetId: String(user._id),
  });

  return {
    issued: true,
    ...(env.NODE_ENV !== 'production' ? { resetToken: rawToken } : {}),
  };
}

export async function resetPasswordWithToken(rawToken: string, newPassword: string) {
  const tokenDoc = await AuthToken.findOne({
    tokenHash: sha256(rawToken),
    type: 'PASSWORD_RESET',
    usedAt: { $exists: false },
    expiresAt: { $gt: new Date() },
  });

  if (!tokenDoc || !tokenDoc.userId) {
    throw new UnauthorizedError('Invalid or expired password reset token');
  }

  const passwordHash = await hashPassword(newPassword);
  await User.updateOne(
    { _id: tokenDoc.userId },
    {
      $set: { passwordHash },
      $inc: { sessionVersion: 1 },
    },
  );
  await Session.updateMany(
    { userId: tokenDoc.userId, revokedAt: { $exists: false } },
    { $set: { revokedAt: new Date() } },
  );

  tokenDoc.usedAt = new Date();
  await tokenDoc.save();

  await recordAuditLog({
    actorUserId: tokenDoc.userId,
    action: 'PASSWORD_RESET_COMPLETED',
    targetType: 'User',
    targetId: String(tokenDoc.userId),
  });
}

export async function acceptEmployeeInvite(params: {
  token: string;
  password: string;
  fullName?: string;
  phone?: string;
  ipAddress?: string;
  userAgent?: string;
}) {
  const tokenDoc = await AuthToken.findOne({
    tokenHash: sha256(params.token),
    type: 'EMPLOYEE_INVITE',
    usedAt: { $exists: false },
    expiresAt: { $gt: new Date() },
  });

  if (!tokenDoc || !tokenDoc.office_id || !tokenDoc.userId) {
    throw new UnauthorizedError('Invalid or expired invitation token');
  }

  const office = await Office.findById(tokenDoc.office_id);
  if (!office || office.status !== 'ACTIVE') {
    throw new ForbiddenError('Office is no longer active');
  }

  const membership = await Membership.findOne({
    office_id: tokenDoc.office_id,
    userId: tokenDoc.userId,
    role: 'EMPLOYEE',
  });
  if (!membership || membership.status === 'DEACTIVATED') {
    throw new ForbiddenError('Invitation has been revoked');
  }

  const passwordHash = await hashPassword(params.password);
  const userUpdates: Record<string, unknown> = {
    passwordHash,
    isActive: true,
    emailVerified: true,
  };
  if (params.fullName?.trim()) userUpdates.fullName = params.fullName.trim();
  if (params.phone?.trim()) userUpdates.phone = params.phone.trim();

  const user = await User.findByIdAndUpdate(
    tokenDoc.userId,
    { $set: userUpdates, $inc: { sessionVersion: 1 } },
    { new: true },
  );
  if (!user) {
    throw new UnauthorizedError('Invited user record not found');
  }

  membership.status = 'ACTIVE';
  await membership.save();

  tokenDoc.usedAt = new Date();
  await tokenDoc.save();

  const tokens = await createSessionTokens({
    userId: user._id as mongoose.Types.ObjectId,
    officeId: tokenDoc.office_id,
    userType: 'EMPLOYEE',
    sessionVersion: user.sessionVersion,
    ipAddress: params.ipAddress,
    userAgent: params.userAgent,
  });

  await recordAuditLog({
    officeId: tokenDoc.office_id,
    actorUserId: user._id as mongoose.Types.ObjectId,
    actorRole: 'EMPLOYEE',
    action: 'EMPLOYEE_INVITE_ACCEPTED',
    targetType: 'User',
    targetId: String(user._id),
    ipAddress: params.ipAddress,
    userAgent: params.userAgent,
  });

  return {
    user: {
      id: String(user._id),
      email: user.email,
      fullName: user.fullName,
      userType: user.userType,
      officeId: String(tokenDoc.office_id),
      permissions: membership.permissions,
    },
    ...tokens,
  };
}
