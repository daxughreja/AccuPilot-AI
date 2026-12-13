import mongoose, { Schema, type Document } from 'mongoose';
import type { UserType } from '@accupilot/shared';

export interface IUser extends Document {
  email: string;
  passwordHash: string;
  fullName: string;
  phone?: string;
  userType: UserType;
  isActive: boolean;
  emailVerified: boolean;
  sessionVersion: number;
  mfaEnabled: boolean;
  mfaSecretEncrypted?: string;
  lastLoginAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const userSchema = new Schema<IUser>(
  {
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    passwordHash: { type: String, required: true, select: false },
    fullName: { type: String, required: true, trim: true, maxlength: 120 },
    phone: { type: String, trim: true, maxlength: 30 },
    userType: {
      type: String,
      enum: ['SUPER_ADMIN', 'CA_OWNER', 'EMPLOYEE', 'CLIENT'],
      required: true,
      index: true,
    },
    isActive: { type: Boolean, default: true, index: true },
    emailVerified: { type: Boolean, default: false },
    sessionVersion: { type: Number, default: 1 },
    mfaEnabled: { type: Boolean, default: false },
    mfaSecretEncrypted: { type: String, select: false },
    lastLoginAt: { type: Date },
  },
  { timestamps: true },
);

export const User = mongoose.model<IUser>('User', userSchema);
