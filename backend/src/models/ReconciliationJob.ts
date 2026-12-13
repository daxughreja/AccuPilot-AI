import mongoose, { Schema, type Document } from 'mongoose';

export interface IReconciliationJob extends Document {
  office_id: mongoose.Types.ObjectId;
  workspaceId?: mongoose.Types.ObjectId;
  clientId: mongoose.Types.ObjectId;
  jobType: 'BANK_RECONCILIATION' | 'PURCHASE_SALES_GST';
  status: 'COMPLETED' | 'NEEDS_REVIEW' | 'APPROVED';
  summary: {
    totalLeftEntries: number;
    totalRightEntries: number;
    exactMatched: number;
    suggestedMatches: number;
    unmatchedLeft: number;
    unmatchedRight: number;
    duplicateCandidates: number;
    amountDiscrepancies: number;
  };
  createdByUserId: mongoose.Types.ObjectId;
  approvedByCaUserId?: mongoose.Types.ObjectId;
  approvedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const reconciliationJobSchema = new Schema<IReconciliationJob>(
  {
    office_id: { type: Schema.Types.ObjectId, ref: 'Office', required: true, index: true },
    workspaceId: { type: Schema.Types.ObjectId, ref: 'AuditWorkspace', index: true },
    clientId: { type: Schema.Types.ObjectId, ref: 'Client', required: true, index: true },
    jobType: {
      type: String,
      enum: ['BANK_RECONCILIATION', 'PURCHASE_SALES_GST'],
      required: true,
    },
    status: {
      type: String,
      enum: ['COMPLETED', 'NEEDS_REVIEW', 'APPROVED'],
      default: 'NEEDS_REVIEW',
    },
    summary: {
      totalLeftEntries: { type: Number, default: 0 },
      totalRightEntries: { type: Number, default: 0 },
      exactMatched: { type: Number, default: 0 },
      suggestedMatches: { type: Number, default: 0 },
      unmatchedLeft: { type: Number, default: 0 },
      unmatchedRight: { type: Number, default: 0 },
      duplicateCandidates: { type: Number, default: 0 },
      amountDiscrepancies: { type: Number, default: 0 },
    },
    createdByUserId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    approvedByCaUserId: { type: Schema.Types.ObjectId, ref: 'User' },
    approvedAt: { type: Date },
  },
  { timestamps: true },
);

export const ReconciliationJob = mongoose.model<IReconciliationJob>(
  'ReconciliationJob',
  reconciliationJobSchema,
);
