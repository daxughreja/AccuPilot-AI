import mongoose, { Schema, type Document } from 'mongoose';

export interface IChecklistItem {
  itemKey: string;
  label: string;
  category: string;
  required: boolean;
  status: 'MISSING' | 'REQUESTED' | 'RECEIVED' | 'VERIFIED' | 'NOT_APPLICABLE';
  linkedDocumentId?: mongoose.Types.ObjectId;
  linkedRequestId?: mongoose.Types.ObjectId;
  notes?: string;
}

export interface IAuditChecklist extends Document {
  office_id: mongoose.Types.ObjectId;
  workspaceId: mongoose.Types.ObjectId;
  clientId: mongoose.Types.ObjectId;
  items: IChecklistItem[];
  createdAt: Date;
  updatedAt: Date;
}

const checklistItemSchema = new Schema<IChecklistItem>(
  {
    itemKey: { type: String, required: true },
    label: { type: String, required: true },
    category: { type: String, required: true },
    required: { type: Boolean, default: true },
    status: {
      type: String,
      enum: ['MISSING', 'REQUESTED', 'RECEIVED', 'VERIFIED', 'NOT_APPLICABLE'],
      default: 'MISSING',
    },
    linkedDocumentId: { type: Schema.Types.ObjectId, ref: 'DocumentRecord' },
    linkedRequestId: { type: Schema.Types.ObjectId, ref: 'DocumentRequest' },
    notes: { type: String, maxlength: 500 },
  },
  { _id: false },
);

const auditChecklistSchema = new Schema<IAuditChecklist>(
  {
    office_id: { type: Schema.Types.ObjectId, ref: 'Office', required: true, index: true },
    workspaceId: {
      type: Schema.Types.ObjectId,
      ref: 'AuditWorkspace',
      required: true,
      unique: true,
    },
    clientId: { type: Schema.Types.ObjectId, ref: 'Client', required: true, index: true },
    items: { type: [checklistItemSchema], default: [] },
  },
  { timestamps: true },
);

export const AuditChecklist = mongoose.model<IAuditChecklist>(
  'AuditChecklist',
  auditChecklistSchema,
);
