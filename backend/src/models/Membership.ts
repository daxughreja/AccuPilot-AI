import mongoose, { Schema, type Document } from 'mongoose';
import { ALL_PERMISSIONS, type MembershipStatus, type PermissionKey } from '@accupilot/shared';

export interface IMembership extends Document {
  office_id: mongoose.Types.ObjectId;
  userId: mongoose.Types.ObjectId;
  role: 'CA_OWNER' | 'EMPLOYEE' | 'CLIENT';
  permissions: PermissionKey[];
  status: MembershipStatus;
  clientId?: mongoose.Types.ObjectId;
  designation?: string;
  invitedByUserId?: mongoose.Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const membershipSchema = new Schema<IMembership>(
  {
    office_id: { type: Schema.Types.ObjectId, ref: 'Office', required: true, index: true },
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    role: {
      type: String,
      enum: ['CA_OWNER', 'EMPLOYEE', 'CLIENT'],
      required: true,
    },
    permissions: {
      type: [String],
      enum: [...ALL_PERMISSIONS],
      default: [],
    },
    status: {
      type: String,
      enum: ['INVITED', 'ACTIVE', 'DEACTIVATED'],
      default: 'ACTIVE',
      index: true,
    },
    clientId: { type: Schema.Types.ObjectId, ref: 'Client', index: true },
    designation: { type: String, trim: true, maxlength: 100 },
    invitedByUserId: { type: Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true },
);

membershipSchema.index({ office_id: 1, userId: 1 }, { unique: true });

export const Membership = mongoose.model<IMembership>('Membership', membershipSchema);
