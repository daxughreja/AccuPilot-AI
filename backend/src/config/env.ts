import dotenv from 'dotenv';
import path from 'node:path';
import { z } from 'zod';

dotenv.config({ path: path.resolve(process.cwd(), '../.env') });
dotenv.config();

const isTest = process.env.NODE_ENV === 'test';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(4000),
  FRONTEND_URL: z.string().url().default('http://localhost:5173'),
  CORS_ORIGIN: z.string().default('http://localhost:5173'),
  MONGODB_URI: z
    .string()
    .min(1)
    .default(
      isTest
        ? 'mongodb://127.0.0.1:27017/accupilot_test'
        : 'mongodb://127.0.0.1:27017/accupilot_dev',
    ),
  JWT_ACCESS_SECRET: z
    .string()
    .min(32)
    .default(
      isTest
        ? 'test-only-access-secret-do-not-use-in-production-1234567890'
        : '',
    ),
  JWT_REFRESH_SECRET: z
    .string()
    .min(32)
    .default(
      isTest
        ? 'test-only-refresh-secret-do-not-use-in-production-1234567890'
        : '',
    ),
  JWT_ACCESS_EXPIRES_IN: z.string().default('15m'),
  JWT_REFRESH_EXPIRES_DAYS: z.coerce.number().int().positive().default(7),
  DATA_ENCRYPTION_KEY: z
    .string()
    .regex(/^[0-9a-fA-F]{64}$/, 'DATA_ENCRYPTION_KEY must be a 64-char hex string (32 bytes)')
    .default(
      isTest
        ? '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'
        : '',
    ),
  PRIVATE_STORAGE_DIR: z.string().default('./storage/private'),
  MAX_FILE_SIZE_MB: z.coerce.number().positive().default(25),
  DOCUMENT_SERVICE_URL: z.string().url().default('http://127.0.0.1:8001'),
  DOCUMENT_SERVICE_SECRET: z
    .string()
    .default(isTest ? 'test-internal-doc-secret' : ''),
  EMAIL_PROVIDER: z.enum(['local_console', 'smtp', 'disabled']).default('disabled'),
  SMTP_HOST: z.string().optional(),
  AI_PROVIDER: z.enum(['unconfigured', 'local_deterministic', 'openai']).default('unconfigured'),
  OPENAI_API_KEY: z.string().optional(),
  OPENAI_MODEL: z.string().default('gpt-4o-mini'),
  OPENAI_TIMEOUT_MS: z.coerce.number().int().positive().default(15000),
  ALLOW_DEV_SEED: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
});

const parsed = envSchema.safeParse(process.env);
if (!parsed.success) {
  console.error('Invalid environment configuration:', parsed.error.flatten().fieldErrors);
  throw new Error('Invalid environment configuration. Check .env against .env.example.');
}

export const env = parsed.data;
