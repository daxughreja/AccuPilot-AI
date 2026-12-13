import mongoose from 'mongoose';
import {
  Client,
  Membership,
  Reminder,
  ReminderExecution,
  User,
  type IReminder,
} from '../models/index.js';
import { dispatchNotification } from './notificationAdapters.js';

let workerTimer: NodeJS.Timeout | null = null;

function computeNextRunAt(current: Date, reminder: IReminder): Date | null {
  const next = new Date(current.getTime());
  switch (reminder.recurrence) {
    case 'DAILY':
      next.setUTCDate(next.getUTCDate() + 1);
      return next;
    case 'WEEKLY':
      next.setUTCDate(next.getUTCDate() + 7);
      return next;
    case 'MONTHLY':
      next.setUTCMonth(next.getUTCMonth() + 1);
      return next;
    case 'CUSTOM_DAYS': {
      const days = Math.max(1, reminder.customIntervalDays || 1);
      next.setUTCDate(next.getUTCDate() + days);
      return next;
    }
    case 'NONE':
    default:
      return null;
  }
}

async function resolveTrustedRecipients(reminder: IReminder) {
  const recipients: Array<{ userId: mongoose.Types.ObjectId; email?: string }> = [];
  const seen = new Set<string>();

  if (
    reminder.clientId &&
    (reminder.recipientScope === 'CLIENT' || reminder.recipientScope === 'BOTH')
  ) {
    // Resolve strictly within the reminder's verified office_id
    const client = await Client.findOne({
      _id: reminder.clientId,
      office_id: reminder.office_id,
      status: 'ACTIVE',
    }).lean();
    if (client?.portalUserId) {
      const user = await User.findOne({ _id: client.portalUserId, isActive: true }).lean();
      if (user) {
        seen.add(String(user._id));
        recipients.push({ userId: user._id as mongoose.Types.ObjectId, email: user.email });
      }
    }
  }

  if (
    reminder.targetEmployeeId &&
    (reminder.recipientScope === 'EMPLOYEE' || reminder.recipientScope === 'BOTH')
  ) {
    const membership = await Membership.findOne({
      office_id: reminder.office_id,
      userId: reminder.targetEmployeeId,
      status: 'ACTIVE',
    }).lean();
    if (membership) {
      const user = await User.findOne({ _id: membership.userId, isActive: true }).lean();
      if (user && !seen.has(String(user._id))) {
        seen.add(String(user._id));
        recipients.push({ userId: user._id as mongoose.Types.ObjectId, email: user.email });
      }
    }
  }

  return recipients;
}

export async function executeReminderNow(
  reminder: IReminder,
  scheduledFor: Date,
): Promise<{ executed: boolean; duplicate: boolean; notificationsCreated: number }> {
  const idempotencyKey = `${String(reminder._id)}:${scheduledFor.toISOString()}`;

  // Atomic idempotency check: prevent duplicate executions for the same scheduled occurrence
  const existingExec = await ReminderExecution.findOne({
    office_id: reminder.office_id,
    idempotencyKey,
  }).lean();
  if (existingExec) {
    return { executed: false, duplicate: true, notificationsCreated: 0 };
  }

  const recipients = await resolveTrustedRecipients(reminder);
  let notificationsCreated = 0;

  for (const r of recipients) {
    for (const channel of reminder.channels) {
      const notif = await dispatchNotification({
        officeId: reminder.office_id,
        recipientUserId: r.userId,
        clientId: reminder.clientId,
        reminderId: reminder._id as mongoose.Types.ObjectId,
        channel,
        title: reminder.title,
        message: reminder.message,
        recipientEmail: r.email,
        idempotencyKey,
      });
      if (notif) {
        notificationsCreated += 1;
      }
    }
  }

  try {
    await ReminderExecution.create({
      office_id: reminder.office_id,
      reminderId: reminder._id,
      idempotencyKey,
      scheduledFor,
      status: 'SUCCEEDED',
      notificationsCreated,
    });
  } catch (err) {
    // Handle concurrent unique index collision gracefully
    if (typeof err === 'object' && err !== null && 'code' in err && (err as { code?: number }).code === 11000) {
      return { executed: false, duplicate: true, notificationsCreated: 0 };
    }
    throw err;
  }

  return { executed: true, duplicate: false, notificationsCreated };
}

export async function processDueRemindersOnce(now = new Date()): Promise<number> {
  let processed = 0;

  while (processed < 50) {
    const lockUntil = new Date(now.getTime() + 60 * 1000);
    const reminder = await Reminder.findOneAndUpdate(
      {
        status: 'ACTIVE',
        nextRunAt: { $lte: now },
        $or: [{ lockUntil: { $exists: false } }, { lockUntil: null }, { lockUntil: { $lt: now } }],
      },
      { $set: { lockUntil } },
      { new: true, sort: { nextRunAt: 1 } },
    );

    if (!reminder) {
      break;
    }

    const scheduledFor = reminder.nextRunAt;
    try {
      await executeReminderNow(reminder, scheduledFor);

      const nextRunAt = computeNextRunAt(scheduledFor, reminder);
      reminder.lastRunAt = now;
      reminder.attemptCount = 0;
      reminder.lastError = undefined;
      reminder.lockUntil = undefined;
      if (nextRunAt) {
        reminder.nextRunAt = nextRunAt;
      } else {
        reminder.status = 'COMPLETED';
      }
      await reminder.save();
      processed += 1;
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unknown reminder execution error';
      reminder.attemptCount += 1;
      reminder.lastError = msg;
      reminder.lockUntil = undefined;
      if (reminder.attemptCount >= reminder.maxRetries) {
        reminder.status = 'FAILED';
      } else {
        // Exponential backoff (1m, 4m, 9m)
        const backoffMs = reminder.attemptCount * reminder.attemptCount * 60 * 1000;
        reminder.nextRunAt = new Date(now.getTime() + backoffMs);
      }
      await reminder.save();
    }
  }

  return processed;
}

export function startReminderScheduler(intervalMs = 30000): void {
  if (workerTimer) return;
  workerTimer = setInterval(() => {
    void processDueRemindersOnce().catch((err) => {
      console.error('Reminder worker tick failed:', err);
    });
  }, intervalMs);
}

export function stopReminderScheduler(): void {
  if (workerTimer) {
    clearInterval(workerTimer);
    workerTimer = null;
  }
}
