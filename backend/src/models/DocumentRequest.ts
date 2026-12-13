import mongoose, { Schema, type Document } from 'mongoose';

export interface IDocumentRequest extends Document {
  office_id: mongoose.Types.ObjectId;
  clientId: mongoose.Types.ObjectId;
  financialYear: string;
  title: string;
  description?: string;
  category: string;
  dueDate?: Date;
  status: 'PENDING' | 'SUBMITTED' | 'APPROVED' | 'REJECTED' | 'CANCELLED';
  requestedByUserId: mongoose.Types.ObjectId;
  fulfilledDocumentIds: mongoose.Types.ObjectId[];
  clientResponseNote?: string;
  reviewerNote?: string;
  reviewedByUserId?: mongoose.Types.ObjectId;
  reviewedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const documentRequestSchema = new Schema<IDocumentRequest>(
  {
    office_id: { type: Schema.Types.ObjectId, ref: 'Office', required: true, index: true },
    clientId: { type: Schema.Types.ObjectId, ref: 'Client', required: true, index: true },
    financialYear: { type: String, required: true, default: '2025-26' },
    title: { type: String, required: true, trim: true, maxlength: 180 },
    description: { type: String, maxlength: 2000 },
    category: { type: String, required: true, default: 'GENERAL', trim: true },
    dueDate: { type: Date },
    status: {
      type: String,
      enum: ['PENDING', 'SUBMITTED', 'APPROVED', 'REJECTED', 'CANCELLED'],
      default: 'PENDING',
      index: true,
    },
    requestedByUserId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    fulfilledDocumentIds: [{ type: Schema.Types.ObjectId, ref: 'DocumentRecord' }],
    clientResponseNote: { type: String, maxlength: 1000 },
    reviewerNote: { type: String, maxlength: 1000 },
    reviewedByUserId: { type: Schema.Types.ObjectId, ref: 'User' },
    reviewedAt: { type: Date },
  },
  { timestamps: true },
);

documentRequestSchema.index({ office_id: 1, clientId: 1, status: 1 });

export const DocumentRequest = mongoose.model<IDocumentRequest>(
  'DocumentRequest',
  documentRequestSchema,
);
