import mongoose, { Schema, type Document } from 'mongoose';

export type CalendarCategory = 'GST' | 'ITR' | 'TAX' | 'PAYMENT' | 'AUDIT' | 'CUSTOM';
export type CalendarStatus = 'UPCOMING' | 'OVERDUE' | 'COMPLETED' | 'CANCELLED';

export interface ICalendarEvent extends Document {
  office_id: mongoose.Types.ObjectId;
  clientId?: mongoose.Types.ObjectId;
  title: string;
  description?: string;
  category: CalendarCategory;
  dueDate: Date;
  priority: 'LOW' | 'MEDIUM' | 'HIGH' | 'URGENT';
  status: CalendarStatus;
  assignedEmployeeId?: mongoose.Types.ObjectId;
  recurrence: 'NONE' | 'MONTHLY' | 'QUARTERLY' | 'YEARLY';
  deadlineVerifiedByCa: boolean;
  verificationNotice: string;
  verifiedByCaUserId?: mongoose.Types.ObjectId;
  verifiedAt?: Date;
  linkedReminderId?: mongoose.Types.ObjectId;
  createdByUserId: mongoose.Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const calendarEventSchema = new Schema<ICalendarEvent>(
  {
    office_id: { type: Schema.Types.ObjectId, ref: 'Office', required: true, index: true },
    clientId: { type: Schema.Types.ObjectId, ref: 'Client', index: true },
    title: { type: String, required: true, trim: true, maxlength: 200 },
    description: { type: String, maxlength: 2000 },
    category: {
      type: String,
      enum: ['GST', 'ITR', 'TAX', 'PAYMENT', 'AUDIT', 'CUSTOM'],
      required: true,
      index: true,
    },
    dueDate: { type: Date, required: true, index: true },
    priority: {
      type: String,
      enum: ['LOW', 'MEDIUM', 'HIGH', 'URGENT'],
      default: 'MEDIUM',
    },
    status: {
      type: String,
      enum: ['UPCOMING', 'OVERDUE', 'COMPLETED', 'CANCELLED'],
      default: 'UPCOMING',
      index: true,
    },
    assignedEmployeeId: { type: Schema.Types.ObjectId, ref: 'User', index: true },
    recurrence: {
      type: String,
      enum: ['NONE', 'MONTHLY', 'QUARTERLY', 'YEARLY'],
      default: 'NONE',
    },
    deadlineVerifiedByCa: { type: Boolean, default: false },
    verificationNotice: {
      type: String,
      default: 'Deadline not yet verified by CA against current statutory notifications.',
    },
    verifiedByCaUserId: { type: Schema.Types.ObjectId, ref: 'User' },
    verifiedAt: { type: Date },
    linkedReminderId: { type: Schema.Types.ObjectId, ref: 'Reminder' },
    createdByUserId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  },
  { timestamps: true },
);

calendarEventSchema.index({ office_id: 1, dueDate: 1, status: 1 });

export const CalendarEvent = mongoose.model<ICalendarEvent>(
  'CalendarEvent',
  calendarEventSchema,
);
