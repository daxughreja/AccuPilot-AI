import mongoose from 'mongoose';
import { AuditLog } from '../models/AuditLog.js';

export interface AuditEventInput {
  officeId?: mongoose.Types.ObjectId | string;
  actorUserId?: mongoose.Types.ObjectId | string;
  actorRole?: string;
  action: string;
  targetType: string;
  targetId?: string;
  status?: 'SUCCESS' | 'DENIED' | 'FAILURE';
  details?: Record<string, unknown>;
  ipAddress?: string;
  userAgent?: string;
}

export async function recordAuditLog(event: AuditEventInput): Promise<void> {
  if (mongoose.connection.readyState !== 1) {
    return;
  }
  try {
    await AuditLog.create({
      office_id: event.officeId,
      actorUserId: event.actorUserId,
      actorRole: event.actorRole,
      action: event.action,
      targetType: event.targetType,
      targetId: event.targetId,
      status: event.status ?? 'SUCCESS',
      details: event.details,
      ipAddress: event.ipAddress,
      userAgent: event.userAgent,
    });
  } catch (err) {
    if (err instanceof Error && err.name === 'MongoClientClosedError') {
      return;
    }
    console.error('Failed to write audit log:', err);
  }
}
