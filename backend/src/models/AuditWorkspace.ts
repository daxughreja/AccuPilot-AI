import mongoose, { Schema, type Document } from 'mongoose';

export type AuditType =
  | 'STATUTORY_AUDIT'
  | 'TAX_AUDIT'
  | 'GST_AUDIT'
  | 'INTERNAL_AUDIT'
  | 'CUSTOM';

export type AuditWorkspaceStatus =
  | 'PLANNING'
  | 'IN_PROGRESS'
  | 'UNDER_REVIEW'
  | 'COMPLETED'
  | 'ON_HOLD';

export interface IAuditWorkspace extends Document {
  office_id: mongoose.Types.ObjectId;
  clientId: mongoose.Types.ObjectId;
  financialYear: string;
  title: string;
  auditType: AuditType;
  auditCategory: string;
  auditScope: string;
  startDate: Date;
  targetDays: number;
  assignedEmployeeIds: mongoose.Types.ObjectId[];
  linkedDocumentIds: mongoose.Types.ObjectId[];
  auditStatus: AuditWorkspaceStatus;
  reviewStatus: 'NOT_STARTED' | 'IN_REVIEW' | 'CA_APPROVED';
  completionStatus: 'OPEN' | 'READY_FOR_SIGN_OFF' | 'SIGNED_OFF_BY_CA';
  totalTransactionsAnalyzed: number;
  approvedByCaUserId?: mongoose.Types.ObjectId;
  approvedAt?: Date;
  caSignOffNote?: string;
  createdByUserId: mongoose.Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const auditWorkspaceSchema = new Schema<IAuditWorkspace>(
  {
    office_id: { type: Schema.Types.ObjectId, ref: 'Office', required: true, index: true },
    clientId: { type: Schema.Types.ObjectId, ref: 'Client', required: true, index: true },
    financialYear: { type: String, required: true, default: '2025-26', index: true },
    title: { type: String, required: true, trim: true, maxlength: 200 },
    auditType: {
      type: String,
      enum: ['STATUTORY_AUDIT', 'TAX_AUDIT', 'GST_AUDIT', 'INTERNAL_AUDIT', 'CUSTOM'],
      default: 'STATUTORY_AUDIT',
    },
    auditCategory: { type: String, required: true, default: 'Statutory Audit' },
    auditScope: { type: String, required: true, maxlength: 2000 },
    startDate: { type: Date, default: Date.now },
    targetDays: { type: Number, default: 2, min: 1, max: 90 },
    assignedEmployeeIds: [{ type: Schema.Types.ObjectId, ref: 'User' }],
    linkedDocumentIds: [{ type: Schema.Types.ObjectId, ref: 'DocumentRecord' }],
    auditStatus: {
      type: String,
      enum: ['PLANNING', 'IN_PROGRESS', 'UNDER_REVIEW', 'COMPLETED', 'ON_HOLD'],
      default: 'PLANNING',
      index: true,
    },
    reviewStatus: {
      type: String,
      enum: ['NOT_STARTED', 'IN_REVIEW', 'CA_APPROVED'],
      default: 'NOT_STARTED',
    },
    completionStatus: {
      type: String,
      enum: ['OPEN', 'READY_FOR_SIGN_OFF', 'SIGNED_OFF_BY_CA'],
      default: 'OPEN',
    },
    totalTransactionsAnalyzed: { type: Number, default: 0 },
    approvedByCaUserId: { type: Schema.Types.ObjectId, ref: 'User' },
    approvedAt: { type: Date },
    caSignOffNote: { type: String, maxlength: 1000 },
    createdByUserId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  },
  { timestamps: true },
);

auditWorkspaceSchema.index({ office_id: 1, clientId: 1, financialYear: 1 });

export const AuditWorkspace = mongoose.model<IAuditWorkspace>(
  'AuditWorkspace',
  auditWorkspaceSchema,
);
