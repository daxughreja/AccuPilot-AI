import { Router } from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import { authenticate, requireOfficeMember } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import { Notification, NotificationPreference } from '../models/index.js';
import { NotFoundError } from '../utils/errors.js';

export const notificationsRouter = Router();

notificationsRouter.use(authenticate, requireOfficeMember);

const notifIdParam = z.object({
  notificationId: z.string().refine((v) => mongoose.isValidObjectId(v), 'Invalid notificationId'),
});

const prefSchema = z
  .object({
    inAppOptIn: z.boolean().optional(),
    emailOptIn: z.boolean().optional(),
    smsOptIn: z.boolean().optional(),
    whatsappOptIn: z.boolean().optional(),
  })
  .strict();

notificationsRouter.get('/', async (req, res, next) => {
  try {
    const items = await Notification.find({
      office_id: req.auth!.officeId,
      recipientUserId: req.auth!.userId,
      channel: 'IN_APP',
    })
      .sort({ createdAt: -1 })
      .limit(100)
      .lean();

    res.json({
      notifications: items.map((n) => ({
        id: String(n._id),
        title: n.title,
        message: n.message,
        deliveryStatus: n.deliveryStatus,
        readAt: n.readAt,
        acknowledgedAt: n.acknowledgedAt,
        createdAt: n.createdAt,
      })),
    });
  } catch (err) {
    next(err);
  }
});

notificationsRouter.post(
  '/:notificationId/acknowledge',
  validate({ params: notifIdParam }),
  async (req, res, next) => {
    try {
      const notif = await Notification.findOne({
        _id: new mongoose.Types.ObjectId(req.params.notificationId),
        office_id: req.auth!.officeId,
        recipientUserId: req.auth!.userId,
      });
      if (!notif) throw new NotFoundError('Notification not found');

      notif.readAt = notif.readAt || new Date();
      notif.acknowledgedAt = new Date();
      notif.deliveryStatus = 'ACKNOWLEDGED';
      await notif.save();

      res.json({
        notification: {
          id: String(notif._id),
          deliveryStatus: notif.deliveryStatus,
          acknowledgedAt: notif.acknowledgedAt,
        },
      });
    } catch (err) {
      next(err);
    }
  },
);

notificationsRouter.get('/preferences', async (req, res, next) => {
  try {
    const pref = await NotificationPreference.findOne({
      office_id: req.auth!.officeId,
      userId: req.auth!.userId,
    }).lean();

    res.json({
      preferences: pref || {
        inAppOptIn: true,
        emailOptIn: true,
        smsOptIn: false,
        whatsappOptIn: false,
      },
    });
  } catch (err) {
    next(err);
  }
});

notificationsRouter.put(
  '/preferences',
  validate({ body: prefSchema }),
  async (req, res, next) => {
    try {
      const pref = await NotificationPreference.findOneAndUpdate(
        { office_id: req.auth!.officeId, userId: req.auth!.userId },
        { $set: req.body },
        { upsert: true, new: true },
      ).lean();

      res.json({ preferences: pref });
    } catch (err) {
      next(err);
    }
  },
);
