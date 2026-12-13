import { createApp } from './app.js';
import { connectDatabase } from './config/db.js';
import { env } from './config/env.js';
import { startReminderScheduler, stopReminderScheduler } from './services/reminderWorker.js';

async function bootstrap() {
  await connectDatabase();
  const app = createApp();
  startReminderScheduler(30000);

  const server = app.listen(env.PORT, () => {
    console.log(`AccuPilot AI backend listening on port ${env.PORT} (${env.NODE_ENV})`);
  });

  process.on('SIGTERM', () => {
    stopReminderScheduler();
    server.close();
  });
}

bootstrap().catch((err) => {
  console.error('Failed to start backend server:', err);
  process.exit(1);
});
