import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { MOCK_REPO, startMockUpstream } from './mock-upstream.mjs';
import { REPO_ROOT, SCHEDULED_API_PATH, WORKER_NAME, startCfDev, triggerScheduled, waitForSynced } from './cf-dev.mjs';

export function e2eVars(mock) {
  return {
    TRACKER_CDN_BASE_URL: mock.cdnBase,
    TRACKER_GITHUB_API_ORIGIN: mock.origin,
    TRACKER_GITHUB_REPO: MOCK_REPO,
    TRACKER_PROBE_BUDGET: '20',
    TRACKER_ISSUE_SEARCH: '1',
    TRACKER_RELEASE_MIN_DATE: '2026-12-15T00:00:00.000Z',
  };
}

export async function startE2EStack({ root = REPO_ROOT, label = 'e2e' } = {}) {
  const mock = await startMockUpstream();
  const scratchDir = join(root, '.scratch', `${label}-${process.pid}`);
  rmSync(scratchDir, { recursive: true, force: true });
  const persistDir = join(scratchDir, 'persist');
  mkdirSync(persistDir, { recursive: true });

  let server = null;
  let stopped = false;
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    try { if (server) await server.stop(); } catch { }
    try { await mock.close(); } catch { }
    try { rmSync(scratchDir, { recursive: true, force: true }); } catch { }
  };

  try {
    server = await startCfDev({ root, persistDir, env: e2eVars(mock), readyTimeoutMs: 40000 });
    const scheduled = await triggerScheduled(server.url);
    if (!scheduled.ok) {
      throw new Error(`POST ${SCHEDULED_API_PATH}?worker=${WORKER_NAME} returned HTTP ${scheduled.status}: ${scheduled.text.slice(0, 300)}\n--- cf dev log tail ---\n${server.tail(50)}`);
    }
    const health = await waitForSynced(server.url, { timeoutMs: 45000 });
    return {
      root,
      mock,
      server,
      health,
      scheduled,
      baseUrl: server.url,
      persistDir,
      scratchDir,
      stop,
    };
  } catch (err) {
    if (server) {
      try { console.error('--- cf dev log tail ---\n' + server.tail(80)); } catch { }
    }
    await stop();
    throw err;
  }
}
