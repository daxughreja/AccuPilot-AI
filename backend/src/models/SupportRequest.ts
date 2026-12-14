import mongoose, { Schema, type Document } from 'mongoose';

export interface ISupportRequest extends Document {
  office_id: mongoose.Types.ObjectId;
  requestedByUserId: mongoose.Types.ObjectId;
  initiatedBy: 'OFFICE' | 'SUPER_ADMIN';
  subject: string;
  description: string;
  reason?: string;
  requestedScope: 'NONE' | 'METADATA_ONLY' | 'SPECIFIC_CLIENT';
  requestedDurationMinutes: number;
  requestedClientId?: mongoose.Types.ObjectId;
  status: 'OPEN' | 'ACCESS_GRANTED' | 'DENIED' | 'RESOLVED' | 'CLOSED';
  accessGrant?: {
    grantedToAdminId?: mongoose.Types.ObjectId;
    approvedByOwnerId?: mongoose.Types.ObjectId;
    scope: 'NONE' | 'METADATA_ONLY' | 'SPECIFIC_CLIENT';
    targetClientId?: mongoose.Types.ObjectId;
    grantedAt?: Date;
    expiresAt?: Date;
    revokedAt?: Date;
    revokedByUserId?: mongoose.Types.ObjectId;
  };
  deniedAt?: Date;
  deniedByUserId?: mongoose.Types.ObjectId;
  accessLogsCount: number;
  createdAt: Date;
  updatedAt: Date;
}

const supportRequestSchema = new Schema<ISupportRequest>(
  {
    office_id: { type: Schema.Types.ObjectId, ref: 'Office', required: true, index: true },
    requestedByUserId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    initiatedBy: {
      type: String,
      enum: ['OFFICE', 'SUPER_ADMIN'],
      default: 'OFFICE',
    },
    subject: { type: String, required: true, trim: true, maxlength: 180 },
    description: { type: String, required: true, maxlength: 3000 },
    reason: { type: String, maxlength: 1000 },
    requestedScope: {
      type: String,
      enum: ['NONE', 'METADATA_ONLY', 'SPECIFIC_CLIENT'],
      default: 'METADATA_ONLY',
    },
    requestedDurationMinutes: { type: Number, min: 5, max: 1440, default: 60 },
    requestedClientId: { type: Schema.Types.ObjectId, ref: 'Client' },
    status: {
      type: String,
      enum: ['OPEN', 'ACCESS_GRANTED', 'DENIED', 'RESOLVED', 'CLOSED'],
      default: 'OPEN',
      index: true,
    },
    accessGrant: {
      grantedToAdminId: { type: Schema.Types.ObjectId, ref: 'User' },
      approvedByOwnerId: { type: Schema.Types.ObjectId, ref: 'User' },
      scope: {
        type: String,
        enum: ['NONE', 'METADATA_ONLY', 'SPECIFIC_CLIENT'],
        default: 'NONE',
      },
      targetClientId: { type: Schema.Types.ObjectId, ref: 'Client' },
      grantedAt: { type: Date },
      expiresAt: { type: Date },
      revokedAt: { type: Date },
      revokedByUserId: { type: Schema.Types.ObjectId, ref: 'User' },
    },
    deniedAt: { type: Date },
    deniedByUserId: { type: Schema.Types.ObjectId, ref: 'User' },
    accessLogsCount: { type: Number, default: 0 },
  },
  { timestamps: true },
);

export const SupportRequest = mongoose.model<ISupportRequest>(
  'SupportRequest',
  supportRequestSchema,
);
