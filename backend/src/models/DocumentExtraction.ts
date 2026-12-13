import mongoose, { Schema, type Document } from 'mongoose';

export type FieldVerificationStatus =
  | 'PENDING_VERIFICATION'
  | 'NEEDS_REVIEW'
  | 'MISSING_OR_UNREADABLE'
  | 'VERIFIED'
  | 'CORRECTED';

export interface IExtractedField {
  fieldKey: string;
  label: string;
  value: string | number | null;
  sourceDocument: string;
  sourceReference?: string | null;
  confidence: number;
  verificationStatus: FieldVerificationStatus;
  verifiedByUserId?: mongoose.Types.ObjectId;
  verifiedAt?: Date;
}

export interface ICorrectionHistoryEntry {
  fieldKey: string;
  previousValue: string | number | null;
  newValue: string | number | null;
  action: 'VERIFIED' | 'CORRECTED';
  correctedByUserId: mongoose.Types.ObjectId;
  correctedByRole: string;
  note?: string;
  timestamp: Date;
}

export interface IDocumentExtraction extends Document {
  office_id: mongoose.Types.ObjectId;
  clientId: mongoose.Types.ObjectId;
  documentId: mongoose.Types.ObjectId;
  documentVersion: number;
  originalFileName: string;
  documentType: string;
  engineUsed: string;
  ocrAvailable: boolean;
  processingStatus: 'COMPLETED' | 'OCR_UNAVAILABLE' | 'ENCRYPTED_OR_UNREADABLE' | 'FAILED';
  overallConfidence: number;
  warnings: string[];
  extractedFields: IExtractedField[];
  tabularRows: Array<Record<string, unknown>>;
  textPreview?: string;
  correctionHistory: ICorrectionHistoryEntry[];
  processedByUserId: mongoose.Types.ObjectId;
  lastReviewedByUserId?: mongoose.Types.ObjectId;
  lastReviewedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const extractedFieldSchema = new Schema<IExtractedField>(
  {
    fieldKey: { type: String, required: true },
    label: { type: String, required: true },
    value: { type: Schema.Types.Mixed, default: null },
    sourceDocument: { type: String, required: true },
    sourceReference: { type: String, default: null },
    confidence: { type: Number, required: true, min: 0, max: 1 },
    verificationStatus: {
      type: String,
      enum: [
        'PENDING_VERIFICATION',
        'NEEDS_REVIEW',
        'MISSING_OR_UNREADABLE',
        'VERIFIED',
        'CORRECTED',
      ],
      default: 'PENDING_VERIFICATION',
    },
    verifiedByUserId: { type: Schema.Types.ObjectId, ref: 'User' },
    verifiedAt: { type: Date },
  },
  { _id: false },
);

const correctionHistorySchema = new Schema<ICorrectionHistoryEntry>(
  {
    fieldKey: { type: String, required: true },
    previousValue: { type: Schema.Types.Mixed, default: null },
    newValue: { type: Schema.Types.Mixed, default: null },
    action: { type: String, enum: ['VERIFIED', 'CORRECTED'], required: true },
    correctedByUserId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    correctedByRole: { type: String, required: true },
    note: { type: String, maxlength: 500 },
    timestamp: { type: Date, default: Date.now },
  },
  { _id: false },
);

const documentExtractionSchema = new Schema<IDocumentExtraction>(
  {
    office_id: { type: Schema.Types.ObjectId, ref: 'Office', required: true, index: true },
    clientId: { type: Schema.Types.ObjectId, ref: 'Client', required: true, index: true },
    documentId: { type: Schema.Types.ObjectId, ref: 'DocumentRecord', required: true, index: true },
    documentVersion: { type: Number, required: true, default: 1 },
    originalFileName: { type: String, required: true },
    documentType: { type: String, required: true },
    engineUsed: { type: String, required: true },
    ocrAvailable: { type: Boolean, required: true },
    processingStatus: {
      type: String,
      enum: ['COMPLETED', 'OCR_UNAVAILABLE', 'ENCRYPTED_OR_UNREADABLE', 'FAILED'],
      required: true,
    },
    overallConfidence: { type: Number, required: true, min: 0, max: 1 },
    warnings: { type: [String], default: [] },
    extractedFields: { type: [extractedFieldSchema], default: [] },
    tabularRows: { type: [Object], default: [] },
    textPreview: { type: String, maxlength: 2500 },
    correctionHistory: { type: [correctionHistorySchema], default: [] },
    processedByUserId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    lastReviewedByUserId: { type: Schema.Types.ObjectId, ref: 'User' },
    lastReviewedAt: { type: Date },
  },
  { timestamps: true },
);

documentExtractionSchema.index({ office_id: 1, clientId: 1, createdAt: -1 });
documentExtractionSchema.index({ office_id: 1, documentId: 1 }, { unique: true });

export const DocumentExtraction = mongoose.model<IDocumentExtraction>(
  'DocumentExtraction',
  documentExtractionSchema,
);
