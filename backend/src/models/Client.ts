import mongoose, { Schema, type Document } from 'mongoose';
import type { ClientEntityType, ClientStatus } from '@accupilot/shared';

export interface IClient extends Document {
  office_id: mongoose.Types.ObjectId;
  clientName: string;
  businessName: string;
  entityType: ClientEntityType;
  email?: string;
  phone?: string;
  address?: string;
  panEncrypted?: string;
  panHash?: string;
  panMasked?: string;
  gstin?: string;
  financialYear: string;
  category?: string;
  status: ClientStatus;
  portalUserId?: mongoose.Types.ObjectId;
  notes?: string;
  bankDetailsEncrypted?: string;
  bankAccountMasked?: string;
  createdByUserId: mongoose.Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const clientSchema = new Schema<IClient>(
  {
    office_id: { type: Schema.Types.ObjectId, ref: 'Office', required: true, index: true },
    clientName: { type: String, required: true, trim: true, maxlength: 140 },
    businessName: { type: String, required: true, trim: true, maxlength: 180 },
    entityType: {
      type: String,
      enum: [
        'INDIVIDUAL',
        'BUSINESS',
        'PROPRIETORSHIP',
        'PARTNERSHIP',
        'LLP',
        'PRIVATE_LIMITED',
        'OTHER',
      ],
      required: true,
    },
    email: { type: String, lowercase: true, trim: true },
    phone: { type: String, trim: true, maxlength: 30 },
    address: { type: String, trim: true, maxlength: 400 },
    panEncrypted: { type: String, select: false },
    panHash: { type: String, index: true },
    panMasked: { type: String },
    gstin: { type: String, uppercase: true, trim: true, maxlength: 15 },
    financialYear: { type: String, required: true, default: '2025-26' },
    category: { type: String, trim: true, maxlength: 80 },
    status: {
      type: String,
      enum: ['ACTIVE', 'ARCHIVED'],
      default: 'ACTIVE',
      index: true,
    },
    portalUserId: { type: Schema.Types.ObjectId, ref: 'User', index: true },
    notes: { type: String, maxlength: 2000 },
    bankDetailsEncrypted: { type: String, select: false },
    bankAccountMasked: { type: String },
    createdByUserId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  },
  { timestamps: true },
);

clientSchema.index({ office_id: 1, status: 1, businessName: 1 });
clientSchema.index({ office_id: 1, panHash: 1 }, { sparse: true });

export const Client = mongoose.model<IClient>('Client', clientSchema);
