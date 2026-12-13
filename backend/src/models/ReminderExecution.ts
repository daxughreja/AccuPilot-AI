import mongoose, { Schema, type Document } from 'mongoose';

export interface IReminderExecution extends Document {
  office_id: mongoose.Types.ObjectId;
  reminderId: mongoose.Types.ObjectId;
  idempotencyKey: string;
  scheduledFor: Date;
  executedAt: Date;
  status: 'SUCCEEDED' | 'PARTIAL' | 'FAILED';
  notificationsCreated: number;
  errorMessage?: string;
}

const reminderExecutionSchema = new Schema<IReminderExecution>(
  {
    office_id: { type: Schema.Types.ObjectId, ref: 'Office', required: true, index: true },
    reminderId: { type: Schema.Types.ObjectId, ref: 'Reminder', required: true, index: true },
    idempotencyKey: { type: String, required: true },
    scheduledFor: { type: Date, required: true },
    executedAt: { type: Date, default: Date.now },
    status: {
      type: String,
      enum: ['SUCCEEDED', 'PARTIAL', 'FAILED'],
      required: true,
    },
    notificationsCreated: { type: Number, default: 0 },
    errorMessage: { type: String, maxlength: 1000 },
  },
  { timestamps: true },
);

reminderExecutionSchema.index({ office_id: 1, idempotencyKey: 1 }, { unique: true });

export const ReminderExecution = mongoose.model<IReminderExecution>(
  'ReminderExecution',
  reminderExecutionSchema,
);
