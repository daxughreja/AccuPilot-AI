import mongoose, { Schema, type Document } from 'mongoose';

export type ReconciliationMatchStatus =
  | 'EXACT_MATCHED'
  | 'SUGGESTED_MATCH'
  | 'MANUAL_MATCHED'
  | 'APPROVED'
  | 'UNMATCHED_BANK'
  | 'UNMATCHED_LEDGER'
  | 'DUPLICATE_CANDIDATE'
  | 'MISMATCH';

export interface IReconciliationResult extends Document {
  office_id: mongoose.Types.ObjectId;
  jobId: mongoose.Types.ObjectId;
  clientId: mongoose.Types.ObjectId;
  matchStatus: ReconciliationMatchStatus;
  leftEntry?: Record<string, unknown>;
  rightEntry?: Record<string, unknown>;
  amountDifference: number;
  dateDifferenceDays: number;
  confidence: number;
  explanation: string;
  reviewedByUserId?: mongoose.Types.ObjectId;
  reviewedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const reconciliationResultSchema = new Schema<IReconciliationResult>(
  {
    office_id: { type: Schema.Types.ObjectId, ref: 'Office', required: true, index: true },
    jobId: { type: Schema.Types.ObjectId, ref: 'ReconciliationJob', required: true, index: true },
    clientId: { type: Schema.Types.ObjectId, ref: 'Client', required: true, index: true },
    matchStatus: {
      type: String,
      enum: [
        'EXACT_MATCHED',
        'SUGGESTED_MATCH',
        'MANUAL_MATCHED',
        'APPROVED',
        'UNMATCHED_BANK',
        'UNMATCHED_LEDGER',
        'DUPLICATE_CANDIDATE',
        'MISMATCH',
      ],
      required: true,
      index: true,
    },
    leftEntry: { type: Object },
    rightEntry: { type: Object },
    amountDifference: { type: Number, default: 0 },
    dateDifferenceDays: { type: Number, default: 0 },
    confidence: { type: Number, required: true, min: 0, max: 1 },
    explanation: { type: String, required: true, maxlength: 1000 },
    reviewedByUserId: { type: Schema.Types.ObjectId, ref: 'User' },
    reviewedAt: { type: Date },
  },
  { timestamps: true },
);

export const ReconciliationResult = mongoose.model<IReconciliationResult>(
  'ReconciliationResult',
  reconciliationResultSchema,
);
