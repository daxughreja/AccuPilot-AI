import mongoose, { Schema, type Document } from 'mongoose';

export type ReminderCategory =
  | 'GST_DEADLINE'
  | 'ITR_DEADLINE'
  | 'PAYMENT_REMINDER'
  | 'MISSING_DOCUMENTS'
  | 'AUDIT_TASK'
  | 'CLIENT_FOLLOWUP'
  | 'CUSTOM';

export type RecurrencePattern = 'NONE' | 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'CUSTOM_DAYS';
export type NotificationChannel = 'IN_APP' | 'EMAIL' | 'SMS' | 'WHATSAPP';

export interface IReminder extends Document {
  office_id: mongoose.Types.ObjectId;
  clientId?: mongoose.Types.ObjectId;
  targetEmployeeId?: mongoose.Types.ObjectId;
  recipientScope: 'CLIENT' | 'EMPLOYEE' | 'BOTH';
  category: ReminderCategory;
  title: string;
  message: string;
  channels: NotificationChannel[];
  recurrence: RecurrencePattern;
  customIntervalDays?: number;
  timezone: string;
  status: 'ACTIVE' | 'PAUSED' | 'COMPLETED' | 'FAILED' | 'CANCELLED';
  nextRunAt: Date;
  lastRunAt?: Date;
  lockUntil?: Date;
  attemptCount: number;
  maxRetries: number;
  lastError?: string;
  createdByUserId: mongoose.Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const reminderSchema = new Schema<IReminder>(
  {
    office_id: { type: Schema.Types.ObjectId, ref: 'Office', required: true, index: true },
    clientId: { type: Schema.Types.ObjectId, ref: 'Client', index: true },
    targetEmployeeId: { type: Schema.Types.ObjectId, ref: 'User', index: true },
    recipientScope: {
      type: String,
      enum: ['CLIENT', 'EMPLOYEE', 'BOTH'],
      default: 'CLIENT',
    },
    category: {
      type: String,
      enum: [
        'GST_DEADLINE',
        'ITR_DEADLINE',
        'PAYMENT_REMINDER',
        'MISSING_DOCUMENTS',
        'AUDIT_TASK',
        'CLIENT_FOLLOWUP',
        'CUSTOM',
      ],
      required: true,
    },
    title: { type: String, required: true, trim: true, maxlength: 180 },
    message: { type: String, required: true, maxlength: 2000 },
    channels: {
      type: [String],
      enum: ['IN_APP', 'EMAIL', 'SMS', 'WHATSAPP'],
      default: ['IN_APP'],
    },
    recurrence: {
      type: String,
      enum: ['NONE', 'DAILY', 'WEEKLY', 'MONTHLY', 'CUSTOM_DAYS'],
      default: 'NONE',
    },
    customIntervalDays: { type: Number, min: 1, max: 365 },
    timezone: { type: String, default: 'Asia/Kolkata' },
    status: {
      type: String,
      enum: ['ACTIVE', 'PAUSED', 'COMPLETED', 'FAILED', 'CANCELLED'],
      default: 'ACTIVE',
      index: true,
    },
    nextRunAt: { type: Date, required: true, index: true },
    lastRunAt: { type: Date },
    lockUntil: { type: Date, index: true },
    attemptCount: { type: Number, default: 0 },
    maxRetries: { type: Number, default: 3 },
    lastError: { type: String, maxlength: 1000 },
    createdByUserId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  },
  { timestamps: true },
);

reminderSchema.index({ status: 1, nextRunAt: 1, lockUntil: 1 });

export const Reminder = mongoose.model<IReminder>('Reminder', reminderSchema);
