#!/usr/bin/env node
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { API_PREFIX, SEED_BUILDS, cdnAppImageUrl, cdnFeedUrl } from '../src/shared/constants.ts';
import { REPO_ROOT, startWranglerDev, triggerScheduled, waitForSynced } from '../tests/e2e/lib/wrangler-dev.mjs';
import { createReporter, eq, includes, matches, ok, short } from '../tests/e2e/lib/report.mjs';

const P = API_PREFIX;
const CDN_BASE = 'https://download.deepseek.com/dsh-desk';
const SEED = SEED_BUILDS[0].version;

function jsonOf(res, label) {
  eq(res.headers.get('content-type'), 'application/json; charset=utf-8', `${label}: content-type`);
  try { return JSON.parse(res.text); } catch { throw new Error(`${label}: expected JSON, got ${short(res.text)}`); }
}

function hostOf(url) {
  try { return new URL(url).host; } catch { return ''; }
}

function pathOf(url) {
  try { return new URL(url).pathname; } catch { return ''; }
}

async function main() {
  const reporter = createReporter();
  const indexFile = join(REPO_ROOT, 'dist', 'client', 'index.html');
  if (!existsSync(indexFile)) {
    reporter.fail('[live] dist/client/index.html exists', `missing ${indexFile}; run pnpm run build first`);
    reporter.summary();
    return 1;
  }
  const scratch = join(REPO_ROOT, '.scratch', `live-${process.pid}`);
  rmSync(scratch, { recursive: true, force: true });
  const persistDir = join(scratch, 'persist');
  mkdirSync(persistDir, { recursive: true });
  let wrangler = null;
  const stop = async () => {
    if (wrangler) {
      const current = wrangler;
      wrangler = null;
      try { await current.stop(); } catch { }
    }
    try { rmSync(scratch, { recursive: true, force: true }); } catch { }
  };
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.once(signal, () => { stop().finally(() => process.exit(130)); });
  }

  try {
    try {
      wrangler = await startWranglerDev({ root: REPO_ROOT, persistDir, vars: { PROBE_BUDGET: '8' }, readyTimeoutMs: 45000 });
    } catch (err) {
      reporter.fail('[live] wrangler dev starts with real upstream defaults', err?.message ?? String(err));
      reporter.summary();
      return 1;
    }
    reporter.pass('[live] wrangler dev started (real vars, PROBE_BUDGET=8)', wrangler.url);
    const baseUrl = wrangler.url;

    try {
      const sched = await triggerScheduled(baseUrl);
      eq(sched.status, 200, 'scheduled trigger status');
      const health = await waitForSynced(baseUrl, { timeoutMs: 90000 });
      reporter.pass('[live] real sync completed via scheduled trigger', `state updated ${health.state_updated_at}`);
    } catch (err) {
      reporter.fail('[live] real sync completes via scheduled trigger + /v1/health', err?.message ?? String(err));
      reporter.note('live network may be unavailable; this is a real result, not a mock pass');
      reporter.summary();
      return 1;
    }

    const realFeeds = { nightly: null, develop: null };
    await reporter.check('[live] direct fetch of real nightly/develop feed YAML (expected versions)', async () => {
      for (const channel of ['nightly', 'develop']) {
        const url = cdnFeedUrl(CDN_BASE, channel);
        const res = await fetch(url, { headers: { accept: 'application/yaml, text/yaml, */*', 'cache-control': 'no-cache' } });
        eq(res.status, 200, `GET ${url} status`);
        const text = await res.text();
        let doc;
        try { doc = parseYaml(text); } catch (err) { throw new Error(`YAML parse failed for ${url}: ${err?.message ?? String(err)}`, { cause: err }); }
        ok(doc && typeof doc === 'object', `feed ${channel} parsed`);
        ok(typeof doc.version === 'string' && doc.version.length > 0, `feed ${channel} version; got ${short(doc.version)}`);
        const file = Array.isArray(doc.files) ? doc.files[0] : null;
        realFeeds[channel] = {
          version: doc.version,
          sha512: file?.sha512 ?? doc.sha512 ?? null,
          size: typeof file?.size === 'number' ? file.size : null,
          releaseDate: doc.releaseDate ?? null,
        };
      }
      return `nightly=${realFeeds.nightly.version}, develop=${realFeeds.develop.version}`;
    });

    const v1 = [];
    async function call(path, opts = {}) {
      const method = opts.method ?? 'GET';
      const res = await fetch(`${baseUrl}${path}`, { redirect: 'manual', ...opts });
      const text = await res.text();
      if (path.startsWith('/v1/')) v1.push({ method, path, status: res.status, headers: res.headers });
      return { status: res.status, headers: res.headers, text, location: res.headers.get('location') };
    }

    await reporter.check('[live] latest plain text matches real nightly/develop feed versions (nightly, develop, dev alias)', async () => {
      ok(realFeeds.nightly?.version, 'real nightly feed version unavailable');
      ok(realFeeds.develop?.version, 'real develop feed version unavailable');
      for (const [alias, channel] of [['nightly', 'nightly'], ['develop', 'develop'], ['dev', 'develop']]) {
        const res = await call(`${P}/${alias}/latest`);
        eq(res.status, 200, `${alias}/latest status`);
        eq(res.headers.get('content-type'), 'text/plain; charset=utf-8', `${alias}/latest content-type`);
        eq(res.headers.get('access-control-allow-origin'), '*', `${alias}/latest CORS`);
        eq(res.text, `${realFeeds[channel].version}\n`, `${alias}/latest body should equal real ${channel} feed version`);
      }
      const healthRes = await call('/v1/health');
      const health = jsonOf(healthRes, 'health');
      eq(healthRes.status, 200, 'health status');
      deepEqHealth(health, realFeeds);
    });

    await reporter.check('[live] latest JSON matches real feed version, sha512/size, and official CDN URL', async () => {
      ok(realFeeds.nightly?.version, 'real nightly feed version unavailable');
      const res = await call(`${P}/nightly/latest?format=json`);
      eq(res.status, 200, 'latest json status');
      eq(res.headers.get('access-control-allow-origin'), '*', 'latest json CORS');
      const body = jsonOf(res, 'latest json');
      const feed = realFeeds.nightly;
      eq(body.version, feed.version, 'latest json version equals real feed version');
      eq(body.channel, 'nightly', 'latest json channel');
      eq(body.feed_state, 'current', 'latest json feed_state');
      eq(hostOf(body.url), 'download.deepseek.com', 'latest json url host');
      ok(pathOf(body.url).startsWith('/dsh-desk/bin/linux-x64/'), `latest json url path; got ${short(pathOf(body.url))}`);
      eq(body.url, cdnAppImageUrl(CDN_BASE, 'nightly', feed.version), 'latest json url equals official CDN AppImage URL for feed version');
      if (feed.sha512 !== null) eq(body.sha512, feed.sha512, 'latest json sha512 matches feed');
      if (feed.size !== null) eq(body.size, feed.size, 'latest json size matches feed');
      eq(body.verification?.status, 'available', 'latest json verification.status');
      eq(body.verification?.http_status, 200, 'latest json verification.http_status');
      eq(body.github?.tag, `dsh-v${feed.version}`, 'latest json github.tag');
      ok(typeof body.download_url === 'string' && body.download_url.startsWith(`${baseUrl}${P}/nightly/`), `latest json download_url; got ${short(body.download_url)}`);
      return `version ${body.version}, sha512 ${String(body.sha512).slice(0, 12)}…`;
    });

    await reporter.check('[live] download/latest redirects to official CDN (nightly root, develop subdir) with correct Location host/path/headers', async () => {
      ok(realFeeds.nightly?.version, 'real nightly feed version unavailable');
      ok(realFeeds.develop?.version, 'real develop feed version unavailable');
      const nightly = await call(`${P}/nightly/download/latest`);
      eq(nightly.status, 302, 'nightly download/latest status');
      eq(hostOf(nightly.location), 'download.deepseek.com', 'nightly Location host');
      ok(pathOf(nightly.location).startsWith('/dsh-desk/bin/linux-x64/'), `nightly Location path; got ${short(pathOf(nightly.location))}`);
      ok(!pathOf(nightly.location).includes('/develop/'), `nightly Location must not use develop dir; got ${short(pathOf(nightly.location))}`);
      eq(pathOf(nightly.location), `/dsh-desk/bin/linux-x64/deepseek-harness-${realFeeds.nightly.version}-linux-x86_64.AppImage`, 'nightly Location filename matches real feed version');
      eq(nightly.headers.get('x-tracker-version'), realFeeds.nightly.version, 'nightly X-Tracker-Version');
      eq(nightly.headers.get('x-tracker-channel'), 'nightly', 'nightly X-Tracker-Channel');
      eq(nightly.headers.get('access-control-allow-origin'), '*', 'nightly redirect CORS');
      includes((nightly.headers.get('access-control-expose-headers') ?? '').toLowerCase(), 'location', 'nightly Expose-Headers Location');
      for (const location of [nightly.location]) {
        const head = await fetch(location, { method: 'HEAD' });
        eq(head.status, 200, `HEAD real nightly latest AppImage ${location}`);
      }
      const develop = await call(`${P}/develop/download/latest`);
      eq(develop.status, 302, 'develop download/latest status');
      eq(hostOf(develop.location), 'download.deepseek.com', 'develop Location host');
      ok(pathOf(develop.location).startsWith('/dsh-desk/bin/linux-x64/develop/'), `develop Location path must include /develop/; got ${short(pathOf(develop.location))}`);
      eq(pathOf(develop.location), `/dsh-desk/bin/linux-x64/develop/deepseek-harness-${realFeeds.develop.version}-linux-x86_64.AppImage`, 'develop Location filename matches real feed version');
      eq(develop.headers.get('x-tracker-version'), realFeeds.develop.version, 'develop X-Tracker-Version');
      eq(develop.headers.get('x-tracker-channel'), 'develop', 'develop X-Tracker-Channel');
      eq(develop.headers.get('access-control-allow-origin'), '*', 'develop redirect CORS');
      const devAlias = await call(`${P}/dev/download/latest`);
      eq(devAlias.status, 302, 'dev download/latest status');
      eq(pathOf(devAlias.location), pathOf(develop.location), 'dev alias Location equals develop');
      eq(devAlias.headers.get('x-tracker-channel'), 'develop', 'dev alias canonical channel header');
      return `nightly=${realFeeds.nightly.version}, develop=${realFeeds.develop.version}`;
    });

    await reporter.check('[live] hidden seed 0.3.0-rc.4.20261218.27 tracked in nightly versions, redirects to official CDN and HEAD 200', async () => {
      const res = await call(`${P}/nightly/versions`);
      eq(res.status, 200, 'nightly versions status');
      const body = jsonOf(res, 'nightly versions');
      eq(body.channel, 'nightly', 'versions channel');
      ok(Array.isArray(body.versions), 'versions array');
      ok(body.versions.some((b) => b.version === realFeeds.nightly?.version), `versions must contain real feed version ${realFeeds.nightly?.version}; got ${short(body.versions.map((b) => b.version))}`);
      const seed = body.versions.find((b) => b.version === SEED);
      ok(seed, `hidden seed ${SEED} missing from nightly versions; got ${short(body.versions.map((b) => b.version))}`);
      eq(seed.channel, 'nightly', 'seed channel');
      eq(seed.feed_state, 'never-referenced', 'seed feed_state');
      eq(seed.verification?.status, 'available', 'seed verification.status');
      ok(Array.isArray(seed.sources) && seed.sources.includes('seed'), `seed sources include seed; got ${short(seed.sources)}`);
      const expectedSeed = cdnAppImageUrl(CDN_BASE, 'nightly', SEED);
      eq(seed.url, expectedSeed, 'seed official CDN URL');
      const dl = await call(`${P}/nightly/download/${SEED}`);
      eq(dl.status, 302, 'seed download status');
      eq(dl.location, expectedSeed, 'seed download Location');
      eq(hostOf(dl.location), 'download.deepseek.com', 'seed Location host');
      eq(dl.headers.get('x-tracker-version'), SEED, 'seed X-Tracker-Version');
      eq(dl.headers.get('access-control-allow-origin'), '*', 'seed redirect CORS');
      const head = await fetch(expectedSeed, { method: 'HEAD' });
      eq(head.status, 200, `HEAD real seed AppImage ${expectedSeed}`);
      const dev = await call(`${P}/develop/download/${SEED}`);
      eq(dev.status, 404, 'develop must not redirect the nightly-only seed');
      eq(dev.location, null, 'develop seed error must not have a Location');
      return `seed HEAD 200, ${String(seed.size)} bytes`;
    });

    await reporter.check('[live] overview: github releases present, latest tag matches feed version, alpha release linked, stored_source kv', async () => {
      ok(realFeeds.nightly?.version, 'real nightly feed version unavailable');
      const res = await call(`${P}/overview`);
      eq(res.status, 200, 'overview status');
      const body = jsonOf(res, 'overview');
      eq(body.site?.unofficial, true, 'overview site.unofficial');
      eq(body.stats?.stored_source, 'kv', 'overview stored_source');
      ok(body.github && typeof body.github === 'object', 'overview.github must be present (real GitHub API reachable)');
      ok(Array.isArray(body.github.releases) && body.github.releases.length > 0, 'overview.github.releases non-empty');
      const version = realFeeds.nightly.version;
      const tag = `dsh-v${version}`;
      const matching = body.github.releases.find((release) => release.tag === tag);
      ok(matching, `overview.github.releases must contain ${tag}; got ${short(body.github.releases.map((r) => r.tag))}`);
      eq(body.github.releases[0].tag, tag, `latest github release tag should correspond to feed latest (${tag})`);
      eq(matching.version, version, 'matching release version');
      eq(matching.linux_appimage, true, 'matching release linux_appimage');
      eq(matching.feed_referenced, true, 'matching release feed_referenced');
      const cdnKeys = matching.cdn_builds.map((b) => `${b.channel}|${b.version}`);
      ok(cdnKeys.includes(`nightly|${version}`), `matching release cdn_builds should include nightly|${version}; got ${short(cdnKeys)}`);
      ok(cdnKeys.includes(`develop|${version}`), `matching release cdn_builds should include develop|${version}; got ${short(cdnKeys)}`);
      eq(body.stats.latest_nightly, version, 'stats.latest_nightly');
      eq(body.stats.latest_develop, realFeeds.develop?.version, 'stats.latest_develop');
      return `releases=${body.github.releases.length}, latest=${tag}, lag=${matching.lag_hours}`;
    });

    await reporter.check('[live] site / returns 200 HTML with #root; /v1/health 200 JSON', async () => {
      const site = await call('/');
      eq(site.status, 200, 'GET / status');
      ok((site.headers.get('content-type') ?? '').startsWith('text/html'), `GET / content-type; got ${short(site.headers.get('content-type'))}`);
      includes(site.text, '<div id="root">', 'index.html contains #root');
      matches(site.text, /<title>[^<]*DSH Linux Tracker/i, 'index.html title');
      const healthRes = await call('/v1/health');
      eq(healthRes.status, 200, 'health status');
      const health = jsonOf(healthRes, 'health');
      eq(health.status, 'ok', 'health.status');
      eq(health.channels?.nightly, realFeeds.nightly?.version, 'health.channels.nightly');
      eq(health.channels?.develop, realFeeds.develop?.version, 'health.channels.develop');
      eq(healthRes.headers.get('access-control-allow-origin'), '*', 'health CORS');
    });

    await reporter.check('[live] /v1 CORS headers on every observed response', async () => {
      const bad = [];
      for (const r of v1) {
        const at = `${r.method} ${r.path} -> ${r.status}`;
        if (r.headers.get('access-control-allow-origin') !== '*') bad.push(`${at}: ACAO=${short(r.headers.get('access-control-allow-origin'))}`);
        if (r.headers.get('x-content-type-options') !== 'nosniff') bad.push(`${at}: nosniff missing`);
      }
      eq(bad.length, 0, `${v1.length} responses; violations: ${short(bad, 1200)}`);
      return `${v1.length} responses`;
    });

    const summary = reporter.summary();
    return summary.failed > 0 ? 1 : 0;
  } finally {
    await stop();
  }
}

function deepEqHealth(health, realFeeds) {
  if (realFeeds.nightly?.version) eq(health.channels?.nightly, realFeeds.nightly.version, 'health.channels.nightly equals real nightly feed version');
  if (realFeeds.develop?.version) eq(health.channels?.develop, realFeeds.develop.version, 'health.channels.develop equals real develop feed version');
}

const code = await main();
process.exit(code);
