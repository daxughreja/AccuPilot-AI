import mongoose, { Schema, type Document } from 'mongoose';

export type AuthTokenType =
  | 'EMAIL_VERIFY'
  | 'PASSWORD_RESET'
  | 'EMPLOYEE_INVITE'
  | 'CLIENT_INVITE';

export interface IAuthToken extends Document {
  userId?: mongoose.Types.ObjectId;
  email: string;
  office_id?: mongoose.Types.ObjectId;
  type: AuthTokenType;
  tokenHash: string;
  expiresAt: Date;
  usedAt?: Date;
  metadata?: Record<string, unknown>;
  createdAt: Date;
  updatedAt: Date;
}

const authTokenSchema = new Schema<IAuthToken>(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', index: true },
    email: { type: String, required: true, lowercase: true, trim: true },
    office_id: { type: Schema.Types.ObjectId, ref: 'Office', index: true },
    type: {
      type: String,
      enum: ['EMAIL_VERIFY', 'PASSWORD_RESET', 'EMPLOYEE_INVITE', 'CLIENT_INVITE'],
      required: true,
      index: true,
    },
    tokenHash: { type: String, required: true, unique: true },
    expiresAt: { type: Date, required: true, index: true },
    usedAt: { type: Date },
    metadata: { type: Schema.Types.Mixed },
  },
  { timestamps: true },
);

export const AuthToken = mongoose.model<IAuthToken>('AuthToken', authTokenSchema);
