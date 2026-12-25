import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { chmodSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPO_ROOT = resolve(fileURLToPath(new URL('../../..', import.meta.url)));
export const WORKER_NAME = 'dsh-desktop-linux-tracker';
export const SCHEDULED_API_PATH = '/cdn-cgi/local/explorer/api/local/scheduled';
export const SCHEDULED_CRON = '*/30 * * * *';

export function sleep(ms) {
  return new Promise((resolvePromise) => setTimeout(resolvePromise, ms));
}

export function getFreePort() {
  return new Promise((resolvePromise, reject) => {
    const server = createServer();
    server.unref();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') { server.close(); reject(new Error('no port')); return; }
      const { port } = address;
      server.close(() => resolvePromise(port));
    });
  });
}

export async function startCfDev({
  root = REPO_ROOT,
  persistDir,
  env = {},
  readyTimeoutMs = 30000,
  extraArgs = [],
  port,
} = {}) {
  if (!persistDir) throw new Error('startCfDev requires persistDir');
  const cfEntry = join(root, 'node_modules/cf/bin/cf');
  if (!existsSync(cfEntry)) {
    throw new Error(`cf is not installed at ${cfEntry}; run pnpm install`);
  }

  const runtimeHome = join(dirname(persistDir), 'home');
  const xdg = {
    config: join(runtimeHome, '.config'),
    cache: join(runtimeHome, '.cache'),
    data: join(runtimeHome, '.local', 'share'),
    state: join(runtimeHome, '.local', 'state'),
    runtime: join(runtimeHome, 'run'),
  };
  for (const dir of [persistDir, runtimeHome, ...Object.values(xdg)]) mkdirSync(dir, { recursive: true });
  chmodSync(xdg.runtime, 0o700);

  const listenPort = port ?? (await getFreePort());
  const args = [
    cfEntry,
    'dev',
    '--',
    '--port', String(listenPort),
    '--strictPort',
    '--host', '127.0.0.1',
    ...extraArgs,
  ];

  const childEnv = {
    ...process.env,
    HOME: runtimeHome,
    XDG_CONFIG_HOME: xdg.config,
    XDG_CACHE_HOME: xdg.cache,
    XDG_DATA_HOME: xdg.data,
    XDG_STATE_HOME: xdg.state,
    XDG_RUNTIME_DIR: xdg.runtime,
    CI: '1',
    NO_COLOR: '1',
    FORCE_COLOR: '0',
    TRACKER_PERSIST_STATE: persistDir,
    TRACKER_INSPECTOR_PORT: 'false',
    ...env,
  };

  const proc = spawn(process.execPath, args, {
    cwd: root,
    env: childEnv,
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  const logs = [];
  let exited = false;
  let exitInfo = null;
  const pushLog = (chunk) => {
    for (const line of String(chunk).split(/\r?\n/)) {
      if (!line.trim()) continue;
      logs.push(line);
      if (logs.length > 500) logs.shift();
    }
  };
  proc.stdout?.setEncoding('utf8');
  proc.stderr?.setEncoding('utf8');
  proc.stdout?.on('data', (c) => { pushLog(c); });
  proc.stderr?.on('data', (c) => { pushLog(c); });
  proc.once('error', (err) => { exited = true; exitInfo = { code: null, signal: null, error: err.message }; pushLog(`spawn error: ${err.message}`); });
  proc.once('exit', (code, signal) => { exited = true; exitInfo = { code, signal }; });
  const killOnParentExit = () => {
    if (proc.exitCode === null) {
      try { process.kill(-proc.pid, 'SIGKILL'); } catch { }
    }
  };
  process.once('exit', killOnParentExit);

  const tail = (count = 40) => logs.slice(-count).join('\n');
  const waitExit = (ms) => new Promise((resolvePromise) => {
    if (exited || proc.exitCode !== null) { resolvePromise(true); return; }
    const timer = setTimeout(() => { proc.off('exit', onExit); resolvePromise(false); }, ms);
    function onExit() { clearTimeout(timer); resolvePromise(true); }
    proc.once('exit', onExit);
  });

  const stop = async () => {
    process.off('exit', killOnParentExit);
    if (!exited && proc.exitCode === null && proc.pid) {
      try { process.kill(-proc.pid, 'SIGTERM'); } catch { }
      if (!(await waitExit(5000))) {
        try { process.kill(-proc.pid, 'SIGKILL'); } catch { }
        await waitExit(1500);
      }
    }
    try { proc.stdout?.destroy(); proc.stderr?.destroy(); } catch { }
  };

  const baseUrl = `http://127.0.0.1:${listenPort}`;
  const deadline = Date.now() + readyTimeoutMs;
  let lastError = null;
  let ready = false;
  while (Date.now() < deadline) {
    if (exited || proc.exitCode !== null) {
      await stop();
      throw new Error(`cf dev exited before becoming ready (code=${exitInfo?.code ?? proc.exitCode}, signal=${exitInfo?.signal ?? proc.signalCode})\n--- cf dev log tail ---\n${tail(50)}`);
    }
    try {
      const res = await fetch(`${baseUrl}/`, { signal: AbortSignal.timeout(2000) });
      await res.arrayBuffer().catch(() => {});
      ready = true;
      break;
    } catch (err) {
      lastError = err;
      await sleep(200);
    }
  }
  if (!ready) {
    const logTail = tail(60);
    await stop();
    throw new Error(`cf dev not ready within ${readyTimeoutMs}ms (${lastError?.message ?? 'no response'})\n--- cf dev log tail ---\n${logTail}`);
  }

  return {
    url: baseUrl,
    port: listenPort,
    pid: proc.pid,
    logs: () => logs.slice(),
    tail,
    stop,
  };
}

export async function triggerScheduled(
  baseUrl,
  { worker = WORKER_NAME, cron = SCHEDULED_CRON, timeoutMs = 30000 } = {},
) {
  const url = `${baseUrl}${SCHEDULED_API_PATH}?worker=${encodeURIComponent(worker)}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ cron }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { json = null; }
  const ok = res.status === 200 && json?.success === true;
  return { status: res.status, text, json, ok };
}

export async function waitForSynced(baseUrl, { timeoutMs = 45000, afterStateUpdatedAt = null } = {}) {
  const deadline = Date.now() + timeoutMs;
  let lastHealth = null;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/v1/health`, { signal: AbortSignal.timeout(5000) });
      const text = await res.text();
      if (res.status === 200) {
        let health;
        try { health = JSON.parse(text); } catch { health = null; }
        lastHealth = health ?? lastHealth;
        if (health?.state_updated_at && health?.channels?.nightly && health?.channels?.develop) {
          const fresh = !afterStateUpdatedAt
            || Date.parse(health.state_updated_at) > Date.parse(afterStateUpdatedAt);
          if (fresh) return health;
        }
      } else {
        lastError = `GET /v1/health -> HTTP ${res.status}: ${text.slice(0, 200)}`;
      }
    } catch (err) {
      lastError = err?.message ?? String(err);
    }
    await sleep(250);
  }
  throw new Error(`tracker state not ready within ${timeoutMs}ms; last health=${JSON.stringify(lastHealth)}; last error=${lastError}`);
}
