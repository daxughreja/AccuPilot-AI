import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { env } from '../config/env.js';

export function getPrivateStorageRoot(): string {
  return path.resolve(process.cwd(), env.PRIVATE_STORAGE_DIR);
}

export async function savePrivateFile(params: {
  officeId: string;
  clientId: string;
  extension: string;
  buffer: Buffer;
}): Promise<{ storageKey: string; sha256: string }> {
  const root = getPrivateStorageRoot();
  const safeExt = params.extension.replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
  const fileId = crypto.randomUUID();
  const relativeKey = path.posix.join(
    params.officeId,
    params.clientId,
    `${fileId}.${safeExt || 'bin'}`,
  );
  const fullPath = path.resolve(root, relativeKey);

  // Prevent path traversal outside private storage root
  if (!fullPath.startsWith(root + path.sep) && fullPath !== root) {
    throw new Error('Invalid storage path');
  }

  await fs.mkdir(path.dirname(fullPath), { recursive: true });
  await fs.writeFile(fullPath, params.buffer);

  const hash = crypto.createHash('sha256').update(params.buffer).digest('hex');
  return { storageKey: relativeKey, sha256: hash };
}

export async function readPrivateFile(storageKey: string): Promise<Buffer> {
  const root = getPrivateStorageRoot();
  const fullPath = path.resolve(root, storageKey);
  if (!fullPath.startsWith(root + path.sep)) {
    throw new Error('Invalid storage key');
  }
  return fs.readFile(fullPath);
}
