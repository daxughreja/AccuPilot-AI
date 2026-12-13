import mongoose, { Schema, type Document } from 'mongoose';

export interface INotificationPreference extends Document {
  office_id: mongoose.Types.ObjectId;
  userId: mongoose.Types.ObjectId;
  inAppOptIn: boolean;
  emailOptIn: boolean;
  smsOptIn: boolean;
  whatsappOptIn: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const notificationPreferenceSchema = new Schema<INotificationPreference>(
  {
    office_id: { type: Schema.Types.ObjectId, ref: 'Office', required: true, index: true },
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    inAppOptIn: { type: Boolean, default: true },
    emailOptIn: { type: Boolean, default: true },
    smsOptIn: { type: Boolean, default: false },
    whatsappOptIn: { type: Boolean, default: false },
  },
  { timestamps: true },
);

notificationPreferenceSchema.index({ office_id: 1, userId: 1 }, { unique: true });

export const NotificationPreference = mongoose.model<INotificationPreference>(
  'NotificationPreference',
  notificationPreferenceSchema,
);
