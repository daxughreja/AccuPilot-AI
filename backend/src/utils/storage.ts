import crypto from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { env } from '../config/env.js';

export function getPrivateStorageRoot(): string {
  return path.resolve(process.cwd(), env.PRIVATE_STORAGE_DIR);
}

export function getStagingStorageRoot(): string {
  return path.resolve(getPrivateStorageRoot(), '_staging');
}

export function resolveSafeStoragePath(storageKey: string): string {
  const root = getPrivateStorageRoot();
  const fullPath = path.resolve(root, storageKey);
  if (!fullPath.startsWith(root + path.sep)) {
    throw new Error('Invalid storage key');
  }
  return fullPath;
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
  const fullPath = resolveSafeStoragePath(relativeKey);

  await fs.mkdir(path.dirname(fullPath), { recursive: true });
  await fs.writeFile(fullPath, params.buffer);

  const hash = crypto.createHash('sha256').update(params.buffer).digest('hex');
  return { storageKey: relativeKey, sha256: hash };
}

export async function promoteStagedFileToPrivateStorage(params: {
  stagedFilePath: string;
  officeId: string;
  clientId: string;
  extension: string;
}): Promise<{ storageKey: string; sha256: string; sizeBytes: number }> {
  const safeExt = params.extension.replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
  const fileId = crypto.randomUUID();
  const relativeKey = path.posix.join(
    params.officeId,
    params.clientId,
    `${fileId}.${safeExt || 'bin'}`,
  );
  const targetPath = resolveSafeStoragePath(relativeKey);
  await fs.mkdir(path.dirname(targetPath), { recursive: true });

  const sha256 = await computeFileSha256(params.stagedFilePath);
  const stat = await fs.stat(params.stagedFilePath);

  try {
    await fs.rename(params.stagedFilePath, targetPath);
  } catch {
    // Fallback if cross-device move occurs
    await fs.copyFile(params.stagedFilePath, targetPath);
    await fs.unlink(params.stagedFilePath).catch(() => undefined);
  }

  return { storageKey: relativeKey, sha256, sizeBytes: stat.size };
}

export async function computeFileSha256(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fsSync.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', reject);
  });
}

export async function readPrivateFile(storageKey: string): Promise<Buffer> {
  const fullPath = resolveSafeStoragePath(storageKey);
  return fs.readFile(fullPath);
}

export function createPrivateReadStream(storageKey: string): fsSync.ReadStream {
  const fullPath = resolveSafeStoragePath(storageKey);
  return fsSync.createReadStream(fullPath);
}

export async function cleanupFiles(paths: Array<string | undefined>): Promise<void> {
  for (const p of paths) {
    if (!p) continue;
    await fs.unlink(p).catch(() => undefined);
  }
}
