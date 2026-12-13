import cookieParser from 'cookie-parser';
import cors from 'cors';
import express from 'express';
import rateLimit from 'express-rate-limit';
import helmet from 'helmet';
import { env } from './config/env.js';
import { auditRouter } from './routes/audit.routes.js';
import { authRouter } from './routes/auth.routes.js';
import { clientsRouter } from './routes/clients.routes.js';
import { documentRequestsRouter } from './routes/documentRequests.routes.js';
import { documentsRouter } from './routes/documents.routes.js';
import { employeesRouter } from './routes/employees.routes.js';
import { extractionsRouter } from './routes/extractions.routes.js';
import { healthRouter } from './routes/health.routes.js';
import { notificationsRouter } from './routes/notifications.routes.js';
import { officeRouter } from './routes/office.routes.js';
import { portalRouter } from './routes/portal.routes.js';
import { remindersRouter } from './routes/reminders.routes.js';
import { tasksRouter } from './routes/tasks.routes.js';
import { errorHandler } from './utils/errors.js';
import { sanitizeInputs } from './utils/sanitize.js';

export function createApp() {
  const app = express();

  app.disable('x-powered-by');
  app.use(helmet());
  app.use(
    cors({
      origin: env.CORS_ORIGIN.split(',').map((s) => s.trim()),
      credentials: true,
    }),
  );

  app.use(
    rateLimit({
      windowMs: 15 * 60 * 1000,
      max: env.NODE_ENV === 'test' ? 5000 : 300,
      standardHeaders: true,
      legacyHeaders: false,
    }),
  );

  app.use(cookieParser());
  app.use(express.json({ limit: '2mb' }));
  app.use(express.urlencoded({ extended: false, limit: '2mb' }));
  app.use(sanitizeInputs);

  app.use('/api/v1/health', healthRouter);
  app.use('/api/v1/auth', authRouter);
  app.use('/api/v1/office', officeRouter);
  app.use('/api/v1/employees', employeesRouter);
  app.use('/api/v1/clients', clientsRouter);
  app.use('/api/v1/documents', documentsRouter);
  app.use('/api/v1/extractions', extractionsRouter);
  app.use('/api/v1/audit', auditRouter);
  app.use('/api/v1/document-requests', documentRequestsRouter);
  app.use('/api/v1/portal', portalRouter);
  app.use('/api/v1/tasks', tasksRouter);
  app.use('/api/v1/reminders', remindersRouter);
  app.use('/api/v1/notifications', notificationsRouter);

  app.use((_req, res) => {
    res.status(404).json({
      error: { code: 'NOT_FOUND', message: 'Endpoint not found' },
    });
  });

  app.use(errorHandler);

  return app;
}
