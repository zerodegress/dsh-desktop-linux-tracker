import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { MOCK_REPO, startMockUpstream } from './mock-upstream.mjs';
import { REPO_ROOT, SCHEDULED_URL_PATH, startWranglerDev, triggerScheduled, waitForSynced } from './wrangler-dev.mjs';

export function e2eVars(mock) {
  return {
    CDN_BASE_URL: mock.cdnBase,
    GITHUB_API_ORIGIN: mock.origin,
    GITHUB_REPO: MOCK_REPO,
    PROBE_BUDGET: '20',
    SYNC_INTERVAL_MINUTES: '30',
    ISSUE_SEARCH: '1',
    RELEASE_MIN_DATE: '2026-12-15T00:00:00.000Z',
  };
}

export async function startE2EStack({ root = REPO_ROOT, label = 'e2e' } = {}) {
  const mock = await startMockUpstream();
  const scratchDir = join(root, '.scratch', `${label}-${process.pid}`);
  rmSync(scratchDir, { recursive: true, force: true });
  const persistDir = join(scratchDir, 'persist');
  mkdirSync(persistDir, { recursive: true });

  let wrangler = null;
  let stopped = false;
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    try { if (wrangler) await wrangler.stop(); } catch { }
    try { await mock.close(); } catch { }
    try { rmSync(scratchDir, { recursive: true, force: true }); } catch { }
  };

  try {
    wrangler = await startWranglerDev({ root, persistDir, vars: e2eVars(mock), readyTimeoutMs: 40000 });
    const scheduled = await triggerScheduled(wrangler.url);
    if (scheduled.status !== 200) {
      throw new Error(`GET ${SCHEDULED_URL_PATH} returned HTTP ${scheduled.status}: ${scheduled.text.slice(0, 300)}\n--- wrangler log tail ---\n${wrangler.tail(50)}`);
    }
    const health = await waitForSynced(wrangler.url, { timeoutMs: 45000 });
    return {
      root,
      mock,
      wrangler,
      health,
      scheduled,
      baseUrl: wrangler.url,
      persistDir,
      scratchDir,
      stop,
    };
  } catch (err) {
    if (wrangler) {
      try { console.error('--- wrangler log tail ---\n' + wrangler.tail(80)); } catch { }
    }
    await stop();
    throw err;
  }
}
