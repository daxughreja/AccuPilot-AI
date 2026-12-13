import mongoose, { Schema, type Document } from 'mongoose';
import type { NotificationChannel } from './Reminder.js';

export type DeliveryStatus =
  | 'PENDING'
  | 'SENT'
  | 'DELIVERED'
  | 'FAILED'
  | 'ACKNOWLEDGED'
  | 'NOT_CONFIGURED';

export interface INotification extends Document {
  office_id: mongoose.Types.ObjectId;
  recipientUserId: mongoose.Types.ObjectId;
  clientId?: mongoose.Types.ObjectId;
  reminderId?: mongoose.Types.ObjectId;
  channel: NotificationChannel;
  title: string;
  message: string;
  deliveryStatus: DeliveryStatus;
  providerName: string;
  providerMessageId?: string;
  failureReason?: string;
  idempotencyKey?: string;
  readAt?: Date;
  acknowledgedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const notificationSchema = new Schema<INotification>(
  {
    office_id: { type: Schema.Types.ObjectId, ref: 'Office', required: true, index: true },
    recipientUserId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    clientId: { type: Schema.Types.ObjectId, ref: 'Client', index: true },
    reminderId: { type: Schema.Types.ObjectId, ref: 'Reminder', index: true },
    channel: {
      type: String,
      enum: ['IN_APP', 'EMAIL', 'SMS', 'WHATSAPP'],
      required: true,
    },
    title: { type: String, required: true, maxlength: 200 },
    message: { type: String, required: true, maxlength: 2000 },
    deliveryStatus: {
      type: String,
      enum: ['PENDING', 'SENT', 'DELIVERED', 'FAILED', 'ACKNOWLEDGED', 'NOT_CONFIGURED'],
      default: 'PENDING',
      index: true,
    },
    providerName: { type: String, required: true },
    providerMessageId: { type: String },
    failureReason: { type: String, maxlength: 500 },
    idempotencyKey: { type: String, index: true },
    readAt: { type: Date },
    acknowledgedAt: { type: Date },
  },
  { timestamps: true },
);

notificationSchema.index({ office_id: 1, recipientUserId: 1, readAt: 1 });
notificationSchema.index(
  { office_id: 1, idempotencyKey: 1, recipientUserId: 1, channel: 1 },
  { unique: true, sparse: true },
);

export const Notification = mongoose.model<INotification>('Notification', notificationSchema);
