import { Router } from 'express';
import { isDatabaseConnected } from '../config/db.js';

export const healthRouter = Router();

healthRouter.get('/', (_req, res) => {
  const dbConnected = isDatabaseConnected();
  res.status(dbConnected ? 200 : 503).json({
    status: dbConnected ? 'ok' : 'degraded',
    service: 'accupilot-backend',
    database: dbConnected ? 'connected' : 'disconnected',
    timestamp: new Date().toISOString(),
  });
});
