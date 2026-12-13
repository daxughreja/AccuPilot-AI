import mongoose, { Schema, type Document } from 'mongoose';

export interface ISession extends Document {
  userId: mongoose.Types.ObjectId;
  office_id?: mongoose.Types.ObjectId;
  refreshTokenHash: string;
  sessionVersion: number;
  expiresAt: Date;
  revokedAt?: Date;
  userAgent?: string;
  ipAddress?: string;
  createdAt: Date;
  updatedAt: Date;
}

const sessionSchema = new Schema<ISession>(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    office_id: { type: Schema.Types.ObjectId, ref: 'Office', index: true },
    refreshTokenHash: { type: String, required: true, unique: true },
    sessionVersion: { type: Number, required: true },
    expiresAt: { type: Date, required: true, index: true },
    revokedAt: { type: Date },
    userAgent: { type: String, maxlength: 300 },
    ipAddress: { type: String, maxlength: 64 },
  },
  { timestamps: true },
);

export const Session = mongoose.model<ISession>('Session', sessionSchema);
