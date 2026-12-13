import mongoose, { Schema, type Document } from 'mongoose';

export type FindingCategory =
  | 'BANK_RECONCILIATION'
  | 'PURCHASE_SALES_MATCH'
  | 'GST_MISMATCH'
  | 'EXPENSE_ANOMALY'
  | 'INCOME_ANOMALY'
  | 'DUPLICATE_TRANSACTION'
  | 'MISSING_DOCUMENT'
  | 'CALCULATION_DISCREPANCY'
  | 'BALANCE_VARIANCE';

export type RiskLevel = 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';

export type FindingStatus =
  | 'AI_DETECTED'
  | 'PENDING_REVIEW'
  | 'CONFIRMED'
  | 'REJECTED'
  | 'RESOLVED'
  | 'ESCALATED';

export interface IFindingReviewEntry {
  previousStatus: FindingStatus;
  newStatus: FindingStatus;
  reviewerUserId: mongoose.Types.ObjectId;
  reviewerRole: string;
  comment?: string;
  timestamp: Date;
}

export interface IAuditFinding extends Document {
  office_id: mongoose.Types.ObjectId;
  workspaceId: mongoose.Types.ObjectId;
  clientId: mongoose.Types.ObjectId;
  financialYear: string;
  category: FindingCategory;
  riskLevel: RiskLevel;
  status: FindingStatus;
  title: string;
  explanation: string;
  evidence: Array<{
    sourceDocument: string;
    sourceReference?: string;
    detail: string;
  }>;
  amountImpact?: number;
  confidence: number;
  assignedEmployeeId?: mongoose.Types.ObjectId;
  linkedTaskId?: mongoose.Types.ObjectId;
  linkedRequestId?: mongoose.Types.ObjectId;
  reviewerUserId?: mongoose.Types.ObjectId;
  reviewedAt?: Date;
  reviewerComment?: string;
  reviewHistory: IFindingReviewEntry[];
  createdAt: Date;
  updatedAt: Date;
}

const auditFindingSchema = new Schema<IAuditFinding>(
  {
    office_id: { type: Schema.Types.ObjectId, ref: 'Office', required: true, index: true },
    workspaceId: { type: Schema.Types.ObjectId, ref: 'AuditWorkspace', required: true, index: true },
    clientId: { type: Schema.Types.ObjectId, ref: 'Client', required: true, index: true },
    financialYear: { type: String, required: true, index: true },
    category: {
      type: String,
      enum: [
        'BANK_RECONCILIATION',
        'PURCHASE_SALES_MATCH',
        'GST_MISMATCH',
        'EXPENSE_ANOMALY',
        'INCOME_ANOMALY',
        'DUPLICATE_TRANSACTION',
        'MISSING_DOCUMENT',
        'CALCULATION_DISCREPANCY',
        'BALANCE_VARIANCE',
      ],
      required: true,
      index: true,
    },
    riskLevel: {
      type: String,
      enum: ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'],
      required: true,
      index: true,
    },
    status: {
      type: String,
      enum: ['AI_DETECTED', 'PENDING_REVIEW', 'CONFIRMED', 'REJECTED', 'RESOLVED', 'ESCALATED'],
      default: 'AI_DETECTED',
      index: true,
    },
    title: { type: String, required: true, maxlength: 220 },
    explanation: { type: String, required: true, maxlength: 2000 },
    evidence: [
      {
        sourceDocument: { type: String, required: true },
        sourceReference: { type: String },
        detail: { type: String, required: true },
      },
    ],
    amountImpact: { type: Number },
    confidence: { type: Number, required: true, min: 0, max: 1 },
    assignedEmployeeId: { type: Schema.Types.ObjectId, ref: 'User', index: true },
    linkedTaskId: { type: Schema.Types.ObjectId, ref: 'Task' },
    linkedRequestId: { type: Schema.Types.ObjectId, ref: 'DocumentRequest' },
    reviewerUserId: { type: Schema.Types.ObjectId, ref: 'User' },
    reviewedAt: { type: Date },
    reviewerComment: { type: String, maxlength: 1500 },
    reviewHistory: [
      {
        previousStatus: { type: String, required: true },
        newStatus: { type: String, required: true },
        reviewerUserId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
        reviewerRole: { type: String, required: true },
        comment: { type: String, maxlength: 1000 },
        timestamp: { type: Date, default: Date.now },
      },
    ],
  },
  { timestamps: true },
);

auditFindingSchema.index({ office_id: 1, workspaceId: 1, riskLevel: 1, status: 1 });

export const AuditFinding = mongoose.model<IAuditFinding>('AuditFinding', auditFindingSchema);
