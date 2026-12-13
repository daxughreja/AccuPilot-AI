import mongoose, { Schema, type Document } from 'mongoose';

export interface IDocumentHistoryEntry {
  action: 'UPLOADED' | 'VERSION_UPLOADED' | 'DOWNLOADED' | 'ARCHIVED' | 'RESTORED' | 'DELETED';
  actorUserId: mongoose.Types.ObjectId;
  actorRole: string;
  timestamp: Date;
  details?: string;
}

export interface IDocumentRecord extends Document {
  office_id: mongoose.Types.ObjectId;
  clientId: mongoose.Types.ObjectId;
  financialYear: string;
  category: string;
  folderPath: string;
  documentGroupId: string;
  originalFileName: string;
  mimeType: string;
  extension: string;
  sizeBytes: number;
  storageKey: string;
  sha256: string;
  version: number;
  previousVersionId?: mongoose.Types.ObjectId;
  isLatestVersion: boolean;
  originalImmutablePreserved: boolean;
  description?: string;
  tags: string[];
  status: 'UPLOADED' | 'PROCESSING' | 'PROCESSED' | 'VERIFIED' | 'ARCHIVED' | 'DELETED';
  clientVisible: boolean;
  uploadedByUserId: mongoose.Types.ObjectId;
  requestId?: mongoose.Types.ObjectId;
  archivedAt?: Date;
  archivedByUserId?: mongoose.Types.ObjectId;
  deletedAt?: Date;
  deletedByUserId?: mongoose.Types.ObjectId;
  deletionReason?: string;
  history: IDocumentHistoryEntry[];
  createdAt: Date;
  updatedAt: Date;
}

const historyEntrySchema = new Schema<IDocumentHistoryEntry>(
  {
    action: {
      type: String,
      enum: ['UPLOADED', 'VERSION_UPLOADED', 'DOWNLOADED', 'ARCHIVED', 'RESTORED', 'DELETED'],
      required: true,
    },
    actorUserId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    actorRole: { type: String, required: true },
    timestamp: { type: Date, default: Date.now },
    details: { type: String, maxlength: 500 },
  },
  { _id: false },
);

const documentRecordSchema = new Schema<IDocumentRecord>(
  {
    office_id: { type: Schema.Types.ObjectId, ref: 'Office', required: true, index: true },
    clientId: { type: Schema.Types.ObjectId, ref: 'Client', required: true, index: true },
    financialYear: { type: String, required: true, default: '2025-26', index: true },
    category: { type: String, required: true, default: 'GENERAL', trim: true, index: true },
    folderPath: { type: String, required: true, trim: true },
    documentGroupId: { type: String, required: true, index: true },
    originalFileName: { type: String, required: true, trim: true, maxlength: 255 },
    mimeType: { type: String, required: true, maxlength: 140 },
    extension: { type: String, required: true, lowercase: true, maxlength: 12 },
    sizeBytes: { type: Number, required: true, min: 1 },
    storageKey: { type: String, required: true, unique: true },
    sha256: { type: String, required: true },
    version: { type: Number, default: 1, min: 1 },
    previousVersionId: { type: Schema.Types.ObjectId, ref: 'DocumentRecord' },
    isLatestVersion: { type: Boolean, default: true, index: true },
    originalImmutablePreserved: { type: Boolean, default: true },
    description: { type: String, maxlength: 1000 },
    tags: { type: [String], default: [] },
    status: {
      type: String,
      enum: ['UPLOADED', 'PROCESSING', 'PROCESSED', 'VERIFIED', 'ARCHIVED', 'DELETED'],
      default: 'UPLOADED',
      index: true,
    },
    clientVisible: { type: Boolean, default: true },
    uploadedByUserId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    requestId: { type: Schema.Types.ObjectId, ref: 'DocumentRequest', index: true },
    archivedAt: { type: Date },
    archivedByUserId: { type: Schema.Types.ObjectId, ref: 'User' },
    deletedAt: { type: Date },
    deletedByUserId: { type: Schema.Types.ObjectId, ref: 'User' },
    deletionReason: { type: String, maxlength: 500 },
    history: { type: [historyEntrySchema], default: [] },
  },
  { timestamps: true },
);

documentRecordSchema.index({ office_id: 1, clientId: 1, financialYear: 1, category: 1 });
documentRecordSchema.index({ office_id: 1, documentGroupId: 1, version: -1 });

export const DocumentRecord = mongoose.model<IDocumentRecord>(
  'DocumentRecord',
  documentRecordSchema,
);
