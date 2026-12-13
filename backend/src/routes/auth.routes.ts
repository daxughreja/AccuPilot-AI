import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { env } from '../config/env.js';
import { authenticate } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import { Membership, Office, User } from '../models/index.js';
import {
  acceptEmployeeInvite,
  loginUser,
  logoutSession,
  refreshAuthSession,
  registerCaOffice,
  requestPasswordReset,
  resetPasswordWithToken,
  verifyEmailToken,
} from '../services/authService.js';

export const authRouter = Router();

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: env.NODE_ENV === 'test' ? 1000 : 25,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    error: { code: 'RATE_LIMITED', message: 'Too many authentication attempts. Try again later.' },
  },
});

const registerSchema = z
  .object({
    officeName: z.string().min(2).max(160),
    caName: z.string().min(2).max(120),
    email: z.string().email(),
    password: z.string().min(8).max(128),
    phone: z.string().max(30).optional(),
    address: z.string().max(400).optional(),
    financialYear: z.string().max(20).optional(),
    timezone: z.string().max(64).optional(),
  })
  .strict();

const loginSchema = z
  .object({
    email: z.string().email(),
    password: z.string().min(1).max(128),
  })
  .strict();

const refreshSchema = z
  .object({
    refreshToken: z.string().min(10).optional(),
  })
  .strict();

const verifyEmailSchema = z
  .object({
    token: z.string().min(10),
  })
  .strict();

const forgotPasswordSchema = z
  .object({
    email: z.string().email(),
  })
  .strict();

const resetPasswordSchema = z
  .object({
    token: z.string().min(10),
    newPassword: z.string().min(8).max(128),
  })
  .strict();

const acceptInviteSchema = z
  .object({
    token: z.string().min(10),
    password: z.string().min(8).max(128),
    fullName: z.string().min(2).max(120).optional(),
    phone: z.string().max(30).optional(),
  })
  .strict();

authRouter.post('/register-office', authLimiter, validate({ body: registerSchema }), async (req, res, next) => {
  try {
    const result = await registerCaOffice({
      ...req.body,
      ipAddress: req.ip,
      userAgent: req.get('user-agent'),
    });
    res.cookie('refreshToken', result.refreshToken, {
      httpOnly: true,
      sameSite: 'lax',
      secure: env.NODE_ENV === 'production',
      expires: result.expiresAt,
    });
    res.status(201).json(result);
  } catch (err) {
    next(err);
  }
});

authRouter.post('/login', authLimiter, validate({ body: loginSchema }), async (req, res, next) => {
  try {
    const result = await loginUser({
      email: req.body.email,
      password: req.body.password,
      ipAddress: req.ip,
      userAgent: req.get('user-agent'),
    });
    res.cookie('refreshToken', result.refreshToken, {
      httpOnly: true,
      sameSite: 'lax',
      secure: env.NODE_ENV === 'production',
      expires: result.expiresAt,
    });
    res.json(result);
  } catch (err) {
    next(err);
  }
});

authRouter.post('/refresh', authLimiter, validate({ body: refreshSchema }), async (req, res, next) => {
  try {
    const refreshToken = req.body.refreshToken || req.cookies?.refreshToken;
    if (!refreshToken) {
      res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'Missing refresh token' } });
      return;
    }
    const tokens = await refreshAuthSession({
      refreshToken,
      ipAddress: req.ip,
      userAgent: req.get('user-agent'),
    });
    res.cookie('refreshToken', tokens.refreshToken, {
      httpOnly: true,
      sameSite: 'lax',
      secure: env.NODE_ENV === 'production',
      expires: tokens.expiresAt,
    });
    res.json(tokens);
  } catch (err) {
    next(err);
  }
});

authRouter.post('/logout', authenticate, async (req, res, next) => {
  try {
    const refreshToken = req.body?.refreshToken || req.cookies?.refreshToken;
    await logoutSession({
      refreshToken,
      userId: req.auth?.userId,
    });
    res.clearCookie('refreshToken');
    res.json({ message: 'Logged out' });
  } catch (err) {
    next(err);
  }
});

authRouter.post('/verify-email', validate({ body: verifyEmailSchema }), async (req, res, next) => {
  try {
    await verifyEmailToken(req.body.token);
    res.json({ message: 'Email verified successfully' });
  } catch (err) {
    next(err);
  }
});

authRouter.post('/forgot-password', authLimiter, validate({ body: forgotPasswordSchema }), async (req, res, next) => {
  try {
    const result = await requestPasswordReset(req.body.email);
    res.json({
      message: 'If the email exists, a password reset link has been generated.',
      ...(result.resetToken ? { resetToken: result.resetToken } : {}),
    });
  } catch (err) {
    next(err);
  }
});

authRouter.post('/reset-password', authLimiter, validate({ body: resetPasswordSchema }), async (req, res, next) => {
  try {
    await resetPasswordWithToken(req.body.token, req.body.newPassword);
    res.json({ message: 'Password reset successfully' });
  } catch (err) {
    next(err);
  }
});

authRouter.post('/accept-invite', authLimiter, validate({ body: acceptInviteSchema }), async (req, res, next) => {
  try {
    const result = await acceptEmployeeInvite({
      ...req.body,
      ipAddress: req.ip,
      userAgent: req.get('user-agent'),
    });
    res.cookie('refreshToken', result.refreshToken, {
      httpOnly: true,
      sameSite: 'lax',
      secure: env.NODE_ENV === 'production',
      expires: result.expiresAt,
    });
    res.json(result);
  } catch (err) {
    next(err);
  }
});

authRouter.get('/me', authenticate, async (req, res, next) => {
  try {
    const user = await User.findById(req.auth!.userId);
    if (!user) {
      res.status(404).json({ error: { code: 'NOT_FOUND', message: 'User not found' } });
      return;
    }

    let office = null;
    let membership = null;
    if (req.auth!.officeId) {
      office = await Office.findById(req.auth!.officeId).select(
        'name slug caName financialYear timezone status settings notificationPreferences',
      );
      membership = await Membership.findOne({
        office_id: req.auth!.officeId,
        userId: user._id,
      }).select('role permissions status designation clientId');
    }

    res.json({
      user: {
        id: String(user._id),
        email: user.email,
        fullName: user.fullName,
        phone: user.phone,
        userType: user.userType,
        emailVerified: user.emailVerified,
        mfaEnabled: user.mfaEnabled,
      },
      office,
      membership,
    });
  } catch (err) {
    next(err);
  }
});
