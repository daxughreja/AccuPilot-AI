import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';

const ROOT = process.cwd();
const MONGO_EXE =
  process.env.MONGOD_PATH || 'C:\\Program Files\\MongoDB\\Server\\8.2\\bin\\mongod.exe';
const MONGO_DATA_DIR = path.join(ROOT, '.tmp-e2e-mongo');
const PRIVATE_STORAGE_DIR = path.join(ROOT, 'storage', 'test-e2e-private');
const PYTHON_EXE = path.join(ROOT, 'document-service', '.venv', 'Scripts', 'python.exe');
const PID_FILE = path.join(ROOT, '.tmp-e2e-pids.json');

function waitForPort(host, port, timeoutMs = 30000) {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const attempt = () => {
      const sock = new net.Socket();
      sock.setTimeout(1000);
      sock.once('connect', () => {
        sock.destroy();
        resolve();
      });
      const retry = () => {
        sock.destroy();
        if (Date.now() - start > timeoutMs) {
          reject(new Error(`Timed out waiting for ${host}:${port}`));
          return;
        }
        setTimeout(attempt, 300);
      };
      sock.once('error', retry);
      sock.once('timeout', retry);
      sock.connect(port, host);
    };
    attempt();
  });
}

async function waitForHttp(url, timeoutMs = 45000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error(`Timed out waiting for HTTP ${url}`);
}

export default async function globalSetup() {
  // Clean any leftover dirs from prior interrupted runs
  fs.rmSync(MONGO_DATA_DIR, { recursive: true, force: true });
  fs.rmSync(PRIVATE_STORAGE_DIR, { recursive: true, force: true });
  fs.mkdirSync(MONGO_DATA_DIR, { recursive: true });
  fs.mkdirSync(PRIVATE_STORAGE_DIR, { recursive: true });

  const pids = [];
  const killAll = () => {
    for (const pid of pids.reverse()) {
      try {
        if (process.platform === 'win32') {
          spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore' });
        } else {
          process.kill(pid, 'SIGKILL');
        }
      } catch {
        // ignore
      }
    }
  };

  try {
    const mongod = spawn(
      MONGO_EXE,
      ['--dbpath', MONGO_DATA_DIR, '--port', '27098', '--bind_ip', '127.0.0.1', '--noauth'],
      { stdio: 'ignore' },
    );
    if (mongod.pid) pids.push(mongod.pid);
    await waitForPort('127.0.0.1', 27098, 30000);

    const sharedEnv = {
      ...process.env,
      NODE_ENV: 'test',
      MONGODB_URI: 'mongodb://127.0.0.1:27098/accupilot_e2e',
      PORT: '4099',
      CORS_ORIGIN: 'http://127.0.0.1:5199',
      JWT_ACCESS_SECRET: 'e2e-access-secret-min-32-characters-1234',
      JWT_REFRESH_SECRET: 'e2e-refresh-secret-min-32-characters-1234',
      DATA_ENCRYPTION_KEY: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
      PRIVATE_STORAGE_DIR,
      DOCUMENT_SERVICE_URL: 'http://127.0.0.1:8009',
      DOCUMENT_SERVICE_SECRET: 'e2e-doc-secret-value-1234',
      AI_PROVIDER: 'local_deterministic',
      EMAIL_PROVIDER: 'local_console',
      VITE_API_PROXY_TARGET: 'http://127.0.0.1:4099',
    };

    const tsxEntry = path.join(ROOT, 'node_modules', 'tsx', 'dist', 'cli.mjs');
    const seed = spawnSync(
      process.execPath,
      [tsxEntry, path.join(ROOT, 'tests', 'e2e', 'seedAdmin.ts')],
      { cwd: ROOT, env: sharedEnv, stdio: 'inherit' },
    );
    if (seed.status !== 0) {
      throw new Error('Failed to seed E2E Super Admin');
    }

    if (fs.existsSync(PYTHON_EXE)) {
      const py = spawn(
        PYTHON_EXE,
        ['-m', 'uvicorn', 'app.main:app', '--host', '127.0.0.1', '--port', '8009'],
        { cwd: path.join(ROOT, 'document-service'), env: sharedEnv, stdio: 'ignore' },
      );
      if (py.pid) pids.push(py.pid);
      await waitForHttp('http://127.0.0.1:8009/health', 30000);
    }

    const backend = spawn(
      process.execPath,
      [tsxEntry, path.join(ROOT, 'backend', 'src', 'server.ts')],
      { cwd: path.join(ROOT, 'backend'), env: sharedEnv, stdio: 'ignore' },
    );
    if (backend.pid) pids.push(backend.pid);
    await waitForHttp('http://127.0.0.1:4099/api/v1/health', 35000);

    const viteEntry = path.join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js');
    const frontend = spawn(
      process.execPath,
      [viteEntry, '--host', '127.0.0.1', '--port', '5199', '--strictPort'],
      { cwd: path.join(ROOT, 'frontend'), env: sharedEnv, stdio: 'ignore' },
    );
    if (frontend.pid) pids.push(frontend.pid);
    await waitForHttp('http://127.0.0.1:5199/', 35000);

    fs.writeFileSync(PID_FILE, JSON.stringify({ pids }), 'utf8');
  } catch (err) {
    killAll();
    throw err;
  }
}
