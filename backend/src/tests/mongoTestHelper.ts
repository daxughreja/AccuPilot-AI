import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import mongoose from 'mongoose';

let mongodProc: ChildProcess | null = null;
let tempDbDir: string | null = null;

function waitForPort(port: number, host = '127.0.0.1', timeoutMs = 15000): Promise<void> {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const attempt = () => {
      const socket = net.createConnection({ port, host });
      socket.once('connect', () => {
        socket.end();
        resolve();
      });
      socket.once('error', () => {
        socket.destroy();
        if (Date.now() - started > timeoutMs) {
          reject(new Error(`Timed out waiting for mongod on ${host}:${port}`));
        } else {
          setTimeout(attempt, 200);
        }
      });
    };
    attempt();
  });
}

export async function startTestMongo(dbName = 'accupilot_phase1_test'): Promise<string> {
  if (process.env.TEST_MONGODB_URI) {
    await mongoose.connect(process.env.TEST_MONGODB_URI);
    return process.env.TEST_MONGODB_URI;
  }

  const port = 27099;
  tempDbDir = await fs.mkdtemp(path.join(os.tmpdir(), 'accupilot-mongo-'));
  const mongodExe = 'C:\\Program Files\\MongoDB\\Server\\8.2\\bin\\mongod.exe';

  mongodProc = spawn(
    mongodExe,
    ['--dbpath', tempDbDir, '--port', String(port), '--bind_ip', '127.0.0.1', '--quiet'],
    { stdio: 'ignore' },
  );

  await waitForPort(port);
  const uri = `mongodb://127.0.0.1:${port}/${dbName}`;
  await mongoose.connect(uri);
  return uri;
}

export async function clearTestDatabase(): Promise<void> {
  if (mongoose.connection.readyState === 1) {
    const collections = await mongoose.connection.db!.collections();
    for (const col of collections) {
      await col.deleteMany({});
    }
  }
}

export async function stopTestMongo(): Promise<void> {
  if (mongoose.connection.readyState !== 0) {
    await mongoose.disconnect();
  }
  if (mongodProc) {
    mongodProc.kill('SIGTERM');
    mongodProc = null;
  }
  if (tempDbDir) {
    await fs.rm(tempDbDir, { recursive: true, force: true }).catch(() => undefined);
    tempDbDir = null;
  }
}
