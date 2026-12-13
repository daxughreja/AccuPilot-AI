import mongoose, { Schema, type Document } from 'mongoose';

export interface IEmployeeAssignment extends Document {
  office_id: mongoose.Types.ObjectId;
  employeeUserId: mongoose.Types.ObjectId;
  clientId: mongoose.Types.ObjectId;
  assignedByUserId: mongoose.Types.ObjectId;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const employeeAssignmentSchema = new Schema<IEmployeeAssignment>(
  {
    office_id: { type: Schema.Types.ObjectId, ref: 'Office', required: true, index: true },
    employeeUserId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    clientId: { type: Schema.Types.ObjectId, ref: 'Client', required: true, index: true },
    assignedByUserId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    isActive: { type: Boolean, default: true, index: true },
  },
  { timestamps: true },
);

employeeAssignmentSchema.index(
  { office_id: 1, employeeUserId: 1, clientId: 1 },
  { unique: true },
);

export const EmployeeAssignment = mongoose.model<IEmployeeAssignment>(
  'EmployeeAssignment',
  employeeAssignmentSchema,
);
