import mongoose, { Schema, type Document } from 'mongoose';

export interface IAuditWorkingPaper extends Document {
  office_id: mongoose.Types.ObjectId;
  workspaceId: mongoose.Types.ObjectId;
  clientId: mongoose.Types.ObjectId;
  title: string;
  auditObjective: string;
  sourceDocuments: string[];
  proceduresPerformed: string[];
  reconciliationSummary: Record<string, unknown>;
  exceptionsIdentified: Array<{
    findingId: string;
    title: string;
    riskLevel: string;
    status: string;
    evidenceRef: string;
  }>;
  evidenceReferences: string[];
  reviewerComments: string[];
  pendingIssues: string[];
  finalStatus: 'DRAFT' | 'UNDER_REVIEW' | 'APPROVED_BY_CA';
  generatedByUserId: mongoose.Types.ObjectId;
  approvedByCaUserId?: mongoose.Types.ObjectId;
  approvedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const auditWorkingPaperSchema = new Schema<IAuditWorkingPaper>(
  {
    office_id: { type: Schema.Types.ObjectId, ref: 'Office', required: true, index: true },
    workspaceId: { type: Schema.Types.ObjectId, ref: 'AuditWorkspace', required: true, index: true },
    clientId: { type: Schema.Types.ObjectId, ref: 'Client', required: true, index: true },
    title: { type: String, required: true, maxlength: 220 },
    auditObjective: { type: String, required: true, maxlength: 2000 },
    sourceDocuments: { type: [String], default: [] },
    proceduresPerformed: { type: [String], default: [] },
    reconciliationSummary: { type: Object, default: {} },
    exceptionsIdentified: { type: [Object], default: [] },
    evidenceReferences: { type: [String], default: [] },
    reviewerComments: { type: [String], default: [] },
    pendingIssues: { type: [String], default: [] },
    finalStatus: {
      type: String,
      enum: ['DRAFT', 'UNDER_REVIEW', 'APPROVED_BY_CA'],
      default: 'DRAFT',
    },
    generatedByUserId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    approvedByCaUserId: { type: Schema.Types.ObjectId, ref: 'User' },
    approvedAt: { type: Date },
  },
  { timestamps: true },
);

export const AuditWorkingPaper = mongoose.model<IAuditWorkingPaper>(
  'AuditWorkingPaper',
  auditWorkingPaperSchema,
);
