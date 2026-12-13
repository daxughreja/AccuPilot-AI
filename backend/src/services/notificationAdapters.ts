import mongoose from 'mongoose';
import { env } from '../config/env.js';
import {
  Notification,
  NotificationPreference,
  Office,
  type DeliveryStatus,
  type NotificationChannel,
} from '../models/index.js';

export interface DispatchPayload {
  officeId: mongoose.Types.ObjectId;
  recipientUserId: mongoose.Types.ObjectId;
  clientId?: mongoose.Types.ObjectId;
  reminderId?: mongoose.Types.ObjectId;
  channel: NotificationChannel;
  title: string;
  message: string;
  recipientEmail?: string;
  idempotencyKey?: string;
}

export interface AdapterResult {
  deliveryStatus: DeliveryStatus;
  providerName: string;
  providerMessageId?: string;
  failureReason?: string;
}

async function sendViaChannelAdapter(
  channel: NotificationChannel,
  payload: DispatchPayload,
): Promise<AdapterResult> {
  if (channel === 'IN_APP') {
    return {
      deliveryStatus: 'DELIVERED',
      providerName: 'accupilot_in_app',
      providerMessageId: `inapp-${Date.now()}`,
    };
  }

  if (channel === 'EMAIL') {
    if (env.EMAIL_PROVIDER === 'local_console') {
      if (env.NODE_ENV !== 'test') {
        console.log(`[EmailAdapter:local_console] To=${payload.recipientEmail} Subject="${payload.title}"`);
      }
      return {
        deliveryStatus: 'SENT',
        providerName: 'local_console',
        providerMessageId: `local-${Date.now()}`,
      };
    }
    if (env.EMAIL_PROVIDER === 'smtp' && env.SMTP_HOST) {
      // SMTP transport adapter placeholder when real SMTP credentials are supplied
      return {
        deliveryStatus: 'NOT_CONFIGURED',
        providerName: 'smtp',
        failureReason: 'SMTP transport requires full SMTP credentials',
      };
    }
    return {
      deliveryStatus: 'NOT_CONFIGURED',
      providerName: 'email_unconfigured',
      failureReason: 'Email provider is not configured; cannot falsely report Sent',
    };
  }

  if (channel === 'SMS') {
    return {
      deliveryStatus: 'NOT_CONFIGURED',
      providerName: 'sms_unconfigured',
      failureReason: 'SMS provider adapter is not configured',
    };
  }

  return {
    deliveryStatus: 'NOT_CONFIGURED',
    providerName: 'whatsapp_unconfigured',
    failureReason: 'WhatsApp Business API adapter is not configured',
  };
}

export async function dispatchNotification(payload: DispatchPayload) {
  const [office, userPref] = await Promise.all([
    Office.findById(payload.officeId).select('notificationPreferences').lean(),
    NotificationPreference.findOne({
      office_id: payload.officeId,
      userId: payload.recipientUserId,
    }).lean(),
  ]);

  const officeAllowed =
    payload.channel === 'IN_APP'
      ? office?.notificationPreferences?.inAppEnabled !== false
      : payload.channel === 'EMAIL'
        ? office?.notificationPreferences?.emailEnabled !== false
        : payload.channel === 'SMS'
          ? Boolean(office?.notificationPreferences?.smsEnabled)
          : Boolean(office?.notificationPreferences?.whatsappEnabled);

  const userOptIn =
    payload.channel === 'IN_APP'
      ? userPref?.inAppOptIn !== false
      : payload.channel === 'EMAIL'
        ? userPref?.emailOptIn !== false
        : payload.channel === 'SMS'
          ? Boolean(userPref?.smsOptIn)
          : Boolean(userPref?.whatsappOptIn);

  if (!officeAllowed || !userOptIn) {
    return null;
  }

  if (payload.idempotencyKey) {
    const existing = await Notification.findOne({
      office_id: payload.officeId,
      idempotencyKey: payload.idempotencyKey,
      recipientUserId: payload.recipientUserId,
      channel: payload.channel,
    });
    if (existing) {
      return existing;
    }
  }

  const adapterResult = await sendViaChannelAdapter(payload.channel, payload);

  return Notification.create({
    office_id: payload.officeId,
    recipientUserId: payload.recipientUserId,
    clientId: payload.clientId,
    reminderId: payload.reminderId,
    channel: payload.channel,
    title: payload.title,
    message: payload.message,
    deliveryStatus: adapterResult.deliveryStatus,
    providerName: adapterResult.providerName,
    providerMessageId: adapterResult.providerMessageId,
    failureReason: adapterResult.failureReason,
    idempotencyKey: payload.idempotencyKey,
  });
}
