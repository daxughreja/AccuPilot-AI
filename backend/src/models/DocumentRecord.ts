import mongoose, { Schema, type Document } from 'mongoose';

export interface IDocumentRecord extends Document {
  office_id: mongoose.Types.ObjectId;
  clientId: mongoose.Types.ObjectId;
  financialYear: string;
  category: string;
  originalFileName: string;
  mimeType: string;
  sizeBytes: number;
  storageKey: string;
  sha256: string;
  version: number;
  status: 'UPLOADED' | 'PROCESSING' | 'PROCESSED' | 'VERIFIED' | 'ARCHIVED';
  clientVisible: boolean;
  uploadedByUserId: mongoose.Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const documentRecordSchema = new Schema<IDocumentRecord>(
  {
    office_id: { type: Schema.Types.ObjectId, ref: 'Office', required: true, index: true },
    clientId: { type: Schema.Types.ObjectId, ref: 'Client', required: true, index: true },
    financialYear: { type: String, required: true, default: '2025-26', index: true },
    category: { type: String, required: true, default: 'GENERAL', trim: true },
    originalFileName: { type: String, required: true, trim: true, maxlength: 255 },
    mimeType: { type: String, required: true, maxlength: 120 },
    sizeBytes: { type: Number, required: true, min: 1 },
    storageKey: { type: String, required: true, unique: true },
    sha256: { type: String, required: true },
    version: { type: Number, default: 1, min: 1 },
    status: {
      type: String,
      enum: ['UPLOADED', 'PROCESSING', 'PROCESSED', 'VERIFIED', 'ARCHIVED'],
      default: 'UPLOADED',
      index: true,
    },
    clientVisible: { type: Boolean, default: true },
    uploadedByUserId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  },
  { timestamps: true },
);

documentRecordSchema.index({ office_id: 1, clientId: 1, financialYear: 1 });

export const DocumentRecord = mongoose.model<IDocumentRecord>(
  'DocumentRecord',
  documentRecordSchema,
);
