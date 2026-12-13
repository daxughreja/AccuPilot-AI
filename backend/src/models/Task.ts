import mongoose, { Schema, type Document } from 'mongoose';

export type TaskPriority = 'LOW' | 'MEDIUM' | 'HIGH' | 'URGENT';
export type TaskStatus =
  | 'PENDING'
  | 'IN_PROGRESS'
  | 'UNDER_REVIEW'
  | 'COMPLETED'
  | 'OVERDUE'
  | 'CANCELLED';

export interface ITaskComment {
  authorUserId: mongoose.Types.ObjectId;
  authorRole: string;
  body: string;
  createdAt: Date;
}

export interface ITaskHistory {
  action: string;
  actorUserId: mongoose.Types.ObjectId;
  actorRole: string;
  timestamp: Date;
  details?: string;
}

export interface ITask extends Document {
  office_id: mongoose.Types.ObjectId;
  clientId?: mongoose.Types.ObjectId;
  title: string;
  description?: string;
  priority: TaskPriority;
  status: TaskStatus;
  dueDate?: Date;
  assignedToUserId?: mongoose.Types.ObjectId;
  createdByUserId: mongoose.Types.ObjectId;
  clientVisible: boolean;
  attachments: Array<{ documentId: mongoose.Types.ObjectId; fileName: string }>;
  comments: ITaskComment[];
  history: ITaskHistory[];
  completedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const taskSchema = new Schema<ITask>(
  {
    office_id: { type: Schema.Types.ObjectId, ref: 'Office', required: true, index: true },
    clientId: { type: Schema.Types.ObjectId, ref: 'Client', index: true },
    title: { type: String, required: true, trim: true, maxlength: 200 },
    description: { type: String, maxlength: 3000 },
    priority: {
      type: String,
      enum: ['LOW', 'MEDIUM', 'HIGH', 'URGENT'],
      default: 'MEDIUM',
      index: true,
    },
    status: {
      type: String,
      enum: ['PENDING', 'IN_PROGRESS', 'UNDER_REVIEW', 'COMPLETED', 'OVERDUE', 'CANCELLED'],
      default: 'PENDING',
      index: true,
    },
    dueDate: { type: Date, index: true },
    assignedToUserId: { type: Schema.Types.ObjectId, ref: 'User', index: true },
    createdByUserId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    clientVisible: { type: Boolean, default: false },
    attachments: [
      {
        documentId: { type: Schema.Types.ObjectId, ref: 'DocumentRecord', required: true },
        fileName: { type: String, required: true },
      },
    ],
    comments: [
      {
        authorUserId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
        authorRole: { type: String, required: true },
        body: { type: String, required: true, maxlength: 1500 },
        createdAt: { type: Date, default: Date.now },
      },
    ],
    history: [
      {
        action: { type: String, required: true },
        actorUserId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
        actorRole: { type: String, required: true },
        timestamp: { type: Date, default: Date.now },
        details: { type: String, maxlength: 500 },
      },
    ],
    completedAt: { type: Date },
  },
  { timestamps: true },
);

taskSchema.index({ office_id: 1, status: 1, dueDate: 1 });
taskSchema.index({ office_id: 1, assignedToUserId: 1, status: 1 });

export const Task = mongoose.model<ITask>('Task', taskSchema);
