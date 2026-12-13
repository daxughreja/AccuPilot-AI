import mongoose, { Schema, type Document } from 'mongoose';
import type { OfficeStatus } from '@accupilot/shared';

export interface IOffice extends Document {
  name: string;
  slug: string;
  caName: string;
  email: string;
  phone?: string;
  address?: string;
  logoStorageKey?: string;
  financialYear: string;
  timezone: string;
  status: OfficeStatus;
  ownerUserId: mongoose.Types.ObjectId;
  settings: {
    aiExternalEnabled: boolean;
    requireTwoStepAuditApproval: boolean;
    defaultAuditCategories: string[];
  };
  notificationPreferences: {
    emailEnabled: boolean;
    inAppEnabled: boolean;
    smsEnabled: boolean;
    whatsappEnabled: boolean;
  };
  createdAt: Date;
  updatedAt: Date;
}

const officeSchema = new Schema<IOffice>(
  {
    name: { type: String, required: true, trim: true, maxlength: 160 },
    slug: { type: String, required: true, unique: true, lowercase: true, trim: true },
    caName: { type: String, required: true, trim: true, maxlength: 120 },
    email: { type: String, required: true, lowercase: true, trim: true },
    phone: { type: String, trim: true, maxlength: 30 },
    address: { type: String, trim: true, maxlength: 400 },
    logoStorageKey: { type: String, trim: true },
    financialYear: { type: String, required: true, default: '2025-26' },
    timezone: { type: String, required: true, default: 'Asia/Kolkata' },
    status: {
      type: String,
      enum: ['PENDING', 'ACTIVE', 'SUSPENDED', 'DEACTIVATED'],
      default: 'ACTIVE',
      index: true,
    },
    ownerUserId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    settings: {
      aiExternalEnabled: { type: Boolean, default: false },
      requireTwoStepAuditApproval: { type: Boolean, default: true },
      defaultAuditCategories: {
        type: [String],
        default: ['Statutory Audit', 'Tax Audit', 'GST Audit', 'Internal Audit'],
      },
    },
    notificationPreferences: {
      emailEnabled: { type: Boolean, default: true },
      inAppEnabled: { type: Boolean, default: true },
      smsEnabled: { type: Boolean, default: false },
      whatsappEnabled: { type: Boolean, default: false },
    },
  },
  { timestamps: true },
);

export const Office = mongoose.model<IOffice>('Office', officeSchema);
