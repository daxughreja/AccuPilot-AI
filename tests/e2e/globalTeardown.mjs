import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const PID_FILE = path.join(ROOT, '.tmp-e2e-pids.json');
const MONGO_DATA_DIR = path.join(ROOT, '.tmp-e2e-mongo');
const PRIVATE_STORAGE_DIR = path.join(ROOT, 'storage', 'test-e2e-private');

export default async function globalTeardown() {
  if (fs.existsSync(PID_FILE)) {
    try {
      const { pids } = JSON.parse(fs.readFileSync(PID_FILE, 'utf8'));
      for (const pid of [...(pids || [])].reverse()) {
        try {
          if (process.platform === 'win32') {
            spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore' });
          } else {
            process.kill(pid, 'SIGKILL');
          }
        } catch {
          // ignore already exited
        }
      }
    } catch {
      // ignore parse error
    }
    fs.rmSync(PID_FILE, { force: true });
  }

  await new Promise((r) => setTimeout(r, 800));
  for (const dir of [MONGO_DATA_DIR, PRIVATE_STORAGE_DIR]) {
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
    } catch {
      // ignore if Windows antivirus holds handle briefly; globalSetup cleans on start
    }
  }
}
