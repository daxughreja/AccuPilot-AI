import type { NextFunction, Request, Response } from 'express';
import mongoose from 'mongoose';
import { Client } from '../models/Client.js';
import { DocumentExtraction } from '../models/DocumentExtraction.js';
import { DocumentRecord } from '../models/DocumentRecord.js';
import { Membership } from '../models/Membership.js';
import { Office } from '../models/Office.js';
import {
  PLAN_DEFAULT_LIMITS,
  Subscription,
  type ISubscription,
} from '../models/Subscription.js';
import { AppError } from '../utils/errors.js';

export interface OfficeUsageSummary {
  usersCount: number;
  clientsCount: number;
  storageBytes: number;
  storageMb: number;
  aiJobsThisMonth: number;
}

export interface EffectiveSubscriptionState {
  subscription: ISubscription;
  usage: OfficeUsageSummary;
  isWritable: boolean;
  inGracePeriod: boolean;
  blockReason: string | null;
}

export async function getOrCreateOfficeSubscription(
  officeId: mongoose.Types.ObjectId | string,
): Promise<ISubscription> {
  const oid = typeof officeId === 'string' ? new mongoose.Types.ObjectId(officeId) : officeId;
  let sub = await Subscription.findOne({ office_id: oid });
  if (!sub) {
    const trialEndsAt = new Date(Date.now() + 14 * 24 * 60 * 60 * 1000);
    sub = await Subscription.create({
      office_id: oid,
      plan: 'FREE',
      status: 'TRIAL',
      limits: PLAN_DEFAULT_LIMITS.FREE,
      startsAt: new Date(),
      trialEndsAt,
      paymentAdapterStatus: 'NOT_CONFIGURED_MANUAL_ADMIN',
    });
  }
  return sub;
}

export async function getOfficeUsage(
  officeId: mongoose.Types.ObjectId | string,
): Promise<OfficeUsageSummary> {
  const oid = typeof officeId === 'string' ? new mongoose.Types.ObjectId(officeId) : officeId;
  const now = new Date();
  const startOfMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1, 0, 0, 0));

  const [usersCount, clientsCount, storageAgg, aiJobsThisMonth] = await Promise.all([
    Membership.countDocuments({
      office_id: oid,
      role: { $in: ['CA_OWNER', 'EMPLOYEE'] },
      status: { $ne: 'DEACTIVATED' },
    }),
    Client.countDocuments({
      office_id: oid,
      status: { $ne: 'ARCHIVED' },
    }),
    DocumentRecord.aggregate<{ totalBytes: number }>([
      { $match: { office_id: oid, status: { $ne: 'DELETED' } } },
      { $group: { _id: null, totalBytes: { $sum: '$sizeBytes' } } },
    ]),
    DocumentExtraction.countDocuments({
      office_id: oid,
      createdAt: { $gte: startOfMonth },
    }),
  ]);

  const storageBytes = storageAgg[0]?.totalBytes ?? 0;
  const storageMb = Number((storageBytes / (1024 * 1024)).toFixed(2));

  return {
    usersCount,
    clientsCount,
    storageBytes,
    storageMb,
    aiJobsThisMonth,
  };
}

export function evaluateSubscriptionWritability(sub: ISubscription): {
  isWritable: boolean;
  inGracePeriod: boolean;
  blockReason: string | null;
  errorCode: string | null;
} {
  const now = new Date();
  const hasActiveGrace = Boolean(sub.gracePeriodEndsAt && sub.gracePeriodEndsAt > now);

  if (sub.status === 'SUSPENDED') {
    return {
      isWritable: false,
      inGracePeriod: false,
      blockReason:
        'Office subscription is suspended. Existing records remain readable, but creating or modifying resources is disabled.',
      errorCode: 'SUBSCRIPTION_SUSPENDED',
    };
  }

  if (sub.status === 'CANCELLED') {
    return {
      isWritable: false,
      inGracePeriod: false,
      blockReason:
        'Office subscription is cancelled. Existing records remain readable in read-only mode until renewed by platform administration.',
      errorCode: 'SUBSCRIPTION_CANCELLED',
    };
  }

  if (sub.status === 'PAST_DUE') {
    if (hasActiveGrace) {
      return { isWritable: true, inGracePeriod: true, blockReason: null, errorCode: null };
    }
    return {
      isWritable: false,
      inGracePeriod: false,
      blockReason:
        'Subscription payment is past due and the grace period has expired. Please contact support to renew.',
      errorCode: 'SUBSCRIPTION_PAST_DUE',
    };
  }

  if (sub.status === 'TRIAL' && sub.trialEndsAt && sub.trialEndsAt <= now) {
    if (hasActiveGrace) {
      return { isWritable: true, inGracePeriod: true, blockReason: null, errorCode: null };
    }
    return {
      isWritable: false,
      inGracePeriod: false,
      blockReason:
        'Free trial period has ended. Existing data is preserved in read-only mode until upgraded.',
      errorCode: 'SUBSCRIPTION_TRIAL_EXPIRED',
    };
  }

  if (sub.status === 'ACTIVE' && sub.currentPeriodEndsAt && sub.currentPeriodEndsAt <= now) {
    if (hasActiveGrace) {
      return { isWritable: true, inGracePeriod: true, blockReason: null, errorCode: null };
    }
    return {
      isWritable: false,
      inGracePeriod: false,
      blockReason:
        'Subscription billing period has expired and grace period has ended. Existing data remains accessible in read-only mode.',
      errorCode: 'SUBSCRIPTION_EXPIRED',
    };
  }

  return { isWritable: true, inGracePeriod: false, blockReason: null, errorCode: null };
}

export async function getEffectiveSubscriptionState(
  officeId: mongoose.Types.ObjectId | string,
): Promise<EffectiveSubscriptionState> {
  const [subscription, usage] = await Promise.all([
    getOrCreateOfficeSubscription(officeId),
    getOfficeUsage(officeId),
  ]);
  const evalResult = evaluateSubscriptionWritability(subscription);
  return {
    subscription,
    usage,
    isWritable: evalResult.isWritable,
    inGracePeriod: evalResult.inGracePeriod,
    blockReason: evalResult.blockReason,
  };
}

export async function assertOfficeWritable(
  officeId: mongoose.Types.ObjectId | string,
): Promise<ISubscription> {
  const office = await Office.findById(officeId).select('status').lean();
  if (!office || office.status !== 'ACTIVE') {
    throw new AppError(
      'Office account is suspended or inactive. Read-only restrictions apply.',
      403,
      'OFFICE_INACTIVE',
    );
  }
  const sub = await getOrCreateOfficeSubscription(officeId);
  const check = evaluateSubscriptionWritability(sub);
  if (!check.isWritable) {
    throw new AppError(
      check.blockReason ?? 'Subscription is not active for write operations.',
      403,
      check.errorCode ?? 'SUBSCRIPTION_INACTIVE',
      { plan: sub.plan, status: sub.status },
    );
  }
  return sub;
}

export async function assertSubscriptionAllowsUserAdd(
  officeId: mongoose.Types.ObjectId | string,
): Promise<void> {
  const sub = await assertOfficeWritable(officeId);
  const usage = await getOfficeUsage(officeId);
  if (usage.usersCount >= sub.limits.maxUsers) {
    throw new AppError(
      `Subscription user limit reached (${usage.usersCount}/${sub.limits.maxUsers} on ${sub.plan} plan). Upgrade plan or deactivate unused accounts.`,
      403,
      'SUBSCRIPTION_LIMIT_REACHED',
      {
        resource: 'users',
        current: usage.usersCount,
        limit: sub.limits.maxUsers,
        plan: sub.plan,
      },
    );
  }
}

export async function assertSubscriptionAllowsClientAdd(
  officeId: mongoose.Types.ObjectId | string,
): Promise<void> {
  const sub = await assertOfficeWritable(officeId);
  const usage = await getOfficeUsage(officeId);
  if (usage.clientsCount >= sub.limits.maxClients) {
    throw new AppError(
      `Subscription client limit reached (${usage.clientsCount}/${sub.limits.maxClients} active clients on ${sub.plan} plan). Archive inactive clients or upgrade plan.`,
      403,
      'SUBSCRIPTION_LIMIT_REACHED',
      {
        resource: 'clients',
        current: usage.clientsCount,
        limit: sub.limits.maxClients,
        plan: sub.plan,
      },
    );
  }
}

export async function assertSubscriptionAllowsStorageAdd(
  officeId: mongoose.Types.ObjectId | string,
  additionalBytes: number,
): Promise<void> {
  const sub = await assertOfficeWritable(officeId);
  const usage = await getOfficeUsage(officeId);
  const projectedMb = Number(((usage.storageBytes + additionalBytes) / (1024 * 1024)).toFixed(2));
  if (projectedMb > sub.limits.maxStorageMb) {
    throw new AppError(
      `Subscription storage limit exceeded (${usage.storageMb} MB used, upload would reach ${projectedMb} MB of ${sub.limits.maxStorageMb} MB on ${sub.plan} plan).`,
      403,
      'SUBSCRIPTION_LIMIT_REACHED',
      {
        resource: 'storageMb',
        current: usage.storageMb,
        projected: projectedMb,
        limit: sub.limits.maxStorageMb,
        plan: sub.plan,
      },
    );
  }
}

export async function assertSubscriptionAllowsAiJob(
  officeId: mongoose.Types.ObjectId | string,
): Promise<void> {
  const sub = await assertOfficeWritable(officeId);
  if (!sub.limits.aiAuditEnabled) {
    throw new AppError(
      `AI processing and audit automation are disabled on the ${sub.plan} plan configuration.`,
      403,
      'SUBSCRIPTION_FEATURE_DISABLED',
      { feature: 'aiAuditEnabled', plan: sub.plan },
    );
  }
  const usage = await getOfficeUsage(officeId);
  if (usage.aiJobsThisMonth >= sub.limits.maxAiJobsPerMonth) {
    throw new AppError(
      `Monthly AI processing quota reached (${usage.aiJobsThisMonth}/${sub.limits.maxAiJobsPerMonth} jobs on ${sub.plan} plan).`,
      403,
      'SUBSCRIPTION_LIMIT_REACHED',
      {
        resource: 'aiJobsPerMonth',
        current: usage.aiJobsThisMonth,
        limit: sub.limits.maxAiJobsPerMonth,
        plan: sub.plan,
      },
    );
  }
}

export async function assertSubscriptionAllowsAiAudit(
  officeId: mongoose.Types.ObjectId | string,
): Promise<void> {
  const sub = await assertOfficeWritable(officeId);
  if (!sub.limits.aiAuditEnabled) {
    throw new AppError(
      `AI Audit Engine is not enabled for your current ${sub.plan} subscription.`,
      403,
      'SUBSCRIPTION_FEATURE_DISABLED',
      { feature: 'aiAuditEnabled', plan: sub.plan },
    );
  }
}

export async function requireWritableSubscriptionMiddleware(
  req: Request,
  _res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    if (!req.auth?.officeId || ['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
      next();
      return;
    }
    await assertOfficeWritable(req.auth.officeId);
    next();
  } catch (err) {
    next(err);
  }
}
