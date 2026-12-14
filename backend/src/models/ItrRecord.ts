import mongoose, { Schema, type Document } from 'mongoose';

export interface IItrLineItem {
  itemKey: string;
  category: string;
  description: string;
  amount: number;
  sourceDocument: string;
  sourceReference?: string;
  verified: boolean;
}

export interface IItrTaxPaidItem {
  taxType: 'TDS' | 'ADVANCE_TAX' | 'SELF_ASSESSMENT';
  description: string;
  amount: number;
  challanOrDeductorRef?: string;
  sourceDocument: string;
  sourceReference?: string;
  verified: boolean;
}

export interface IItrCorrectionEntry {
  section: string;
  description: string;
  previousAmount?: number;
  newAmount?: number;
  actorUserId: mongoose.Types.ObjectId;
  actorRole: string;
  note?: string;
  timestamp: Date;
}

export interface IItrRecord extends Document {
  office_id: mongoose.Types.ObjectId;
  clientId: mongoose.Types.ObjectId;
  financialYear: string;
  assessmentYear: string;
  itrFormType: 'ITR-1' | 'ITR-2' | 'ITR-3' | 'ITR-4' | 'ITR-5' | 'ITR-6' | 'OTHER';
  regime: 'NEW' | 'OLD';
  filingStatus: 'DRAFT_ONLY_NO_AUTO_FILING';
  linkedDocumentIds: mongoose.Types.ObjectId[];
  incomeItems: IItrLineItem[];
  deductionItems: IItrLineItem[];
  taxesPaidItems: IItrTaxPaidItem[];
  missingItems: string[];
  draftCalculation: {
    grossTotalIncome: number;
    totalDeductions: number;
    taxableIncome: number;
    estimatedTaxBeforeCredits: number;
    totalTaxesPaid: number;
    netPayableOrRefund: number;
    explanations: string[];
    isFinal: boolean;
    disclaimer: string;
  };
  status: 'DRAFT' | 'NEEDS_INFO' | 'UNDER_REVIEW' | 'CA_VERIFIED';
  correctionHistory: IItrCorrectionEntry[];
  reviewNote?: string;
  verifiedByCaUserId?: mongoose.Types.ObjectId;
  verifiedAt?: Date;
  createdByUserId: mongoose.Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const itrRecordSchema = new Schema<IItrRecord>(
  {
    office_id: { type: Schema.Types.ObjectId, ref: 'Office', required: true, index: true },
    clientId: { type: Schema.Types.ObjectId, ref: 'Client', required: true, index: true },
    financialYear: { type: String, required: true, default: '2025-26', index: true },
    assessmentYear: { type: String, required: true, default: '2026-27' },
    itrFormType: {
      type: String,
      enum: ['ITR-1', 'ITR-2', 'ITR-3', 'ITR-4', 'ITR-5', 'ITR-6', 'OTHER'],
      default: 'ITR-1',
    },
    regime: { type: String, enum: ['NEW', 'OLD'], default: 'NEW' },
    filingStatus: {
      type: String,
      enum: ['DRAFT_ONLY_NO_AUTO_FILING'],
      default: 'DRAFT_ONLY_NO_AUTO_FILING',
    },
    linkedDocumentIds: [{ type: Schema.Types.ObjectId, ref: 'DocumentRecord' }],
    incomeItems: { type: [Object], default: [] },
    deductionItems: { type: [Object], default: [] },
    taxesPaidItems: { type: [Object], default: [] },
    missingItems: { type: [String], default: [] },
    draftCalculation: {
      grossTotalIncome: { type: Number, default: 0 },
      totalDeductions: { type: Number, default: 0 },
      taxableIncome: { type: Number, default: 0 },
      estimatedTaxBeforeCredits: { type: Number, default: 0 },
      totalTaxesPaid: { type: Number, default: 0 },
      netPayableOrRefund: { type: Number, default: 0 },
      explanations: { type: [String], default: [] },
      isFinal: { type: Boolean, default: false },
      disclaimer: {
        type: String,
        default:
          'DRAFT CALCULATION ONLY. Not a final tax assessment or filed return. Qualified CA verification and statutory rules check are required.',
      },
    },
    status: {
      type: String,
      enum: ['DRAFT', 'NEEDS_INFO', 'UNDER_REVIEW', 'CA_VERIFIED'],
      default: 'DRAFT',
      index: true,
    },
    correctionHistory: { type: [Object], default: [] },
    reviewNote: { type: String, maxlength: 1500 },
    verifiedByCaUserId: { type: Schema.Types.ObjectId, ref: 'User' },
    verifiedAt: { type: Date },
    createdByUserId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  },
  { timestamps: true },
);

itrRecordSchema.index({ office_id: 1, clientId: 1, assessmentYear: 1 });

export const ItrRecord = mongoose.model<IItrRecord>('ItrRecord', itrRecordSchema);
