import mongoose, { Schema, type Document } from 'mongoose';
import type { SubscriptionPlan, SubscriptionStatus } from '@accupilot/shared';

export interface ISubscription extends Document {
  office_id: mongoose.Types.ObjectId;
  plan: SubscriptionPlan;
  status: SubscriptionStatus;
  limits: {
    maxUsers: number;
    maxClients: number;
    maxStorageMb: number;
    maxAiJobsPerMonth: number;
    aiAuditEnabled: boolean;
  };
  startsAt?: Date;
  trialEndsAt?: Date;
  currentPeriodEndsAt?: Date;
  gracePeriodEndsAt?: Date;
  cancelledAt?: Date;
  paymentAdapterStatus: 'NOT_CONFIGURED_MANUAL_ADMIN';
  createdAt: Date;
  updatedAt: Date;
}

export const PLAN_DEFAULT_LIMITS: Record<
  SubscriptionPlan,
  ISubscription['limits']
> = {
  FREE: {
    maxUsers: 3,
    maxClients: 15,
    maxStorageMb: 500,
    maxAiJobsPerMonth: 50,
    aiAuditEnabled: true,
  },
  BASIC: {
    maxUsers: 10,
    maxClients: 100,
    maxStorageMb: 5120,
    maxAiJobsPerMonth: 500,
    aiAuditEnabled: true,
  },
  PROFESSIONAL: {
    maxUsers: 35,
    maxClients: 500,
    maxStorageMb: 25600,
    maxAiJobsPerMonth: 2500,
    aiAuditEnabled: true,
  },
  ENTERPRISE: {
    maxUsers: 250,
    maxClients: 5000,
    maxStorageMb: 256000,
    maxAiJobsPerMonth: 25000,
    aiAuditEnabled: true,
  },
};

const subscriptionSchema = new Schema<ISubscription>(
  {
    office_id: { type: Schema.Types.ObjectId, ref: 'Office', required: true, unique: true },
    plan: {
      type: String,
      enum: ['FREE', 'BASIC', 'PROFESSIONAL', 'ENTERPRISE'],
      default: 'FREE',
    },
    status: {
      type: String,
      enum: ['TRIAL', 'ACTIVE', 'PAST_DUE', 'SUSPENDED', 'CANCELLED'],
      default: 'TRIAL',
      index: true,
    },
    limits: {
      maxUsers: { type: Number, required: true },
      maxClients: { type: Number, required: true },
      maxStorageMb: { type: Number, required: true },
      maxAiJobsPerMonth: { type: Number, required: true },
      aiAuditEnabled: { type: Boolean, default: true },
    },
    startsAt: { type: Date, default: () => new Date() },
    trialEndsAt: { type: Date },
    currentPeriodEndsAt: { type: Date },
    gracePeriodEndsAt: { type: Date },
    cancelledAt: { type: Date },
    paymentAdapterStatus: {
      type: String,
      enum: ['NOT_CONFIGURED_MANUAL_ADMIN'],
      default: 'NOT_CONFIGURED_MANUAL_ADMIN',
    },
  },
  { timestamps: true },
);

export const Subscription = mongoose.model<ISubscription>('Subscription', subscriptionSchema);
