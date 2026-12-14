import mongoose, { Schema, type Document } from 'mongoose';

export interface IGstInvoiceRow {
  invoiceNumber: string;
  invoiceDate: string;
  gstin?: string;
  partyName: string;
  taxableValue: number;
  cgst: number;
  sgst: number;
  igst: number;
  totalAmount: number;
  sourceDocument: string;
  sourceReference?: string;
}

export interface IGstMismatchDetail {
  type:
    | 'INVALID_GSTIN'
    | 'CALCULATION_MISMATCH'
    | 'DUPLICATE_INVOICE'
    | 'MISSING_IN_GST'
    | 'MISSING_IN_BOOKS'
    | 'AMOUNT_MISMATCH'
    | 'UNUSUAL_VALUE';
  severity: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
  invoiceNumber: string;
  explanation: string;
  sourceDocument: string;
  sourceReference?: string;
  amountImpact?: number;
}

export interface IGstRecord extends Document {
  office_id: mongoose.Types.ObjectId;
  clientId: mongoose.Types.ObjectId;
  financialYear: string;
  period: string;
  recordType: 'SALES_REGISTER' | 'PURCHASE_REGISTER' | 'GSTR_1' | 'GSTR_2B' | 'RECONCILIATION';
  title: string;
  portalIntegrationStatus: 'NOT_CONNECTED_MANUAL_IMPORT';
  sourceDocumentIds: mongoose.Types.ObjectId[];
  booksInvoices: IGstInvoiceRow[];
  gstInvoices: IGstInvoiceRow[];
  reconciliationJobId?: mongoose.Types.ObjectId;
  mismatches: IGstMismatchDetail[];
  missingDocuments: string[];
  summary: {
    booksCount: number;
    gstCount: number;
    totalBooksTaxable: number;
    totalBooksTax: number;
    totalGstTaxable: number;
    totalGstTax: number;
    mismatchCount: number;
  };
  status: 'DRAFT' | 'UNDER_REVIEW' | 'CA_APPROVED';
  reviewNote?: string;
  reviewedByUserId?: mongoose.Types.ObjectId;
  reviewedAt?: Date;
  approvedByCaUserId?: mongoose.Types.ObjectId;
  approvedAt?: Date;
  createdByUserId: mongoose.Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const gstRecordSchema = new Schema<IGstRecord>(
  {
    office_id: { type: Schema.Types.ObjectId, ref: 'Office', required: true, index: true },
    clientId: { type: Schema.Types.ObjectId, ref: 'Client', required: true, index: true },
    financialYear: { type: String, required: true, default: '2025-26', index: true },
    period: { type: String, required: true, default: 'FY 2025-26', trim: true },
    recordType: {
      type: String,
      enum: ['SALES_REGISTER', 'PURCHASE_REGISTER', 'GSTR_1', 'GSTR_2B', 'RECONCILIATION'],
      default: 'RECONCILIATION',
    },
    title: { type: String, required: true, trim: true, maxlength: 200 },
    portalIntegrationStatus: {
      type: String,
      enum: ['NOT_CONNECTED_MANUAL_IMPORT'],
      default: 'NOT_CONNECTED_MANUAL_IMPORT',
    },
    sourceDocumentIds: [{ type: Schema.Types.ObjectId, ref: 'DocumentRecord' }],
    booksInvoices: { type: [Object], default: [] },
    gstInvoices: { type: [Object], default: [] },
    reconciliationJobId: { type: Schema.Types.ObjectId, ref: 'ReconciliationJob' },
    mismatches: { type: [Object], default: [] },
    missingDocuments: { type: [String], default: [] },
    summary: {
      booksCount: { type: Number, default: 0 },
      gstCount: { type: Number, default: 0 },
      totalBooksTaxable: { type: Number, default: 0 },
      totalBooksTax: { type: Number, default: 0 },
      totalGstTaxable: { type: Number, default: 0 },
      totalGstTax: { type: Number, default: 0 },
      mismatchCount: { type: Number, default: 0 },
    },
    status: {
      type: String,
      enum: ['DRAFT', 'UNDER_REVIEW', 'CA_APPROVED'],
      default: 'DRAFT',
      index: true,
    },
    reviewNote: { type: String, maxlength: 1500 },
    reviewedByUserId: { type: Schema.Types.ObjectId, ref: 'User' },
    reviewedAt: { type: Date },
    approvedByCaUserId: { type: Schema.Types.ObjectId, ref: 'User' },
    approvedAt: { type: Date },
    createdByUserId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  },
  { timestamps: true },
);

gstRecordSchema.index({ office_id: 1, clientId: 1, financialYear: 1, createdAt: -1 });

export const GstRecord = mongoose.model<IGstRecord>('GstRecord', gstRecordSchema);
