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

const SENSITIVE_KEY_PATTERN =
  /(password|secret|token|apikey|api_key|authorization|cookie|panencrypted|bankdetails|privatekey)/i;

function sanitizeAuditValue(value: unknown, depth = 0): unknown {
  if (depth > 4) return '[TRUNCATED]';
  if (Array.isArray(value)) {
    return value.slice(0, 25).map((item) => sanitizeAuditValue(item, depth + 1));
  }
  if (value !== null && typeof value === 'object') {
    if (value instanceof Date || value instanceof mongoose.Types.ObjectId) {
      return String(value);
    }
    const clean: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEY_PATTERN.test(key)) {
        clean[key] = '[REDACTED]';
      } else if (key.toLowerCase() === 'pan' && typeof val === 'string') {
        clean[key] = val.length >= 4 ? `XXXXXX${val.slice(-4)}` : '[REDACTED]';
      } else {
        clean[key] = sanitizeAuditValue(val, depth + 1);
      }
    }
    return clean;
  }
  return value;
}

export async function recordAuditLog(event: AuditEventInput): Promise<void> {
  if (mongoose.connection.readyState !== 1) {
    return;
  }
  try {
    const safeDetails = event.details
      ? (sanitizeAuditValue(event.details) as Record<string, unknown>)
      : undefined;

    await AuditLog.create({
      office_id: event.officeId,
      actorUserId: event.actorUserId,
      actorRole: event.actorRole,
      action: event.action,
      targetType: event.targetType,
      targetId: event.targetId,
      status: event.status ?? 'SUCCESS',
      details: safeDetails,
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
