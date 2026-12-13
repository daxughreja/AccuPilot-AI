import mongoose, { Schema, type Document } from 'mongoose';

export interface IAuditLog extends Document {
  office_id?: mongoose.Types.ObjectId;
  actorUserId?: mongoose.Types.ObjectId;
  actorRole?: string;
  action: string;
  targetType: string;
  targetId?: string;
  status: 'SUCCESS' | 'DENIED' | 'FAILURE';
  details?: Record<string, unknown>;
  ipAddress?: string;
  userAgent?: string;
  createdAt: Date;
}

const auditLogSchema = new Schema<IAuditLog>(
  {
    office_id: { type: Schema.Types.ObjectId, ref: 'Office', index: true },
    actorUserId: { type: Schema.Types.ObjectId, ref: 'User', index: true },
    actorRole: { type: String },
    action: { type: String, required: true, index: true },
    targetType: { type: String, required: true },
    targetId: { type: String },
    status: {
      type: String,
      enum: ['SUCCESS', 'DENIED', 'FAILURE'],
      default: 'SUCCESS',
      index: true,
    },
    details: { type: Schema.Types.Mixed },
    ipAddress: { type: String, maxlength: 64 },
    userAgent: { type: String, maxlength: 300 },
  },
  {
    timestamps: { createdAt: true, updatedAt: false },
  },
);

auditLogSchema.index({ office_id: 1, createdAt: -1 });

export const AuditLog = mongoose.model<IAuditLog>('AuditLog', auditLogSchema);
