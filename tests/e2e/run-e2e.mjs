#!/usr/bin/env node
import { join } from 'node:path';
import semver from 'semver';
import {
  API_PREFIX, DISCLAIMER, SITE_NAME, UPSTREAM_REPO_URL, UPSTREAM_SITE_URL, appImageFilename,
} from '../../src/shared/constants.ts';
import {
  ALPHA, ALPHA_LAST_MODIFIED, ALPHA_RELEASE_DATE, ALPHA_SHA512, ALPHA_SIZE, ALL_SOURCES, BUILD_LAST_MODIFIED,
  BUILD_SIZE, DEVELOP_VERSIONS, FEED_LAST_MODIFIED, HIDDEN_BUILD_VERSIONS, HIDDEN_SEED, HIDDEN_GITHUB, ISSUE_BUILD,
  NIGHTLY_VERSIONS, OVERVIEW_PATH, PROBE_BUILD, RELEASES, SOURCE_BY_VERSION, TAG_BUILD, buildUrl, downloadApiUrl,
  expectedProbeQueue, feedUrls,
} from './lib/fixture-expectations.mjs';
import { MOCK_REPO } from './lib/mock-upstream.mjs';
import { createReporter, deepEq, eq, includes, matches, ok, short } from './lib/report.mjs';
import { startE2EStack } from './lib/stack.mjs';
import { REPO_ROOT, triggerScheduled, waitForSynced } from './lib/cf-dev.mjs';
import { runBrowserSmoke } from '../browser/smoke.mjs';

const P = API_PREFIX;
const REPO = MOCK_REPO;
const DISCLAIMER_EN = 'Unofficial community project; not affiliated with DeepSeek. Downloads link directly to the official CDN.';
const releaseUrl = (tag) => `https://github.com/deepseek-ai/deepseek-harness/releases/tag/${tag}`;
const isIso = (value) => typeof value === 'string' && value.length > 0 && !Number.isNaN(Date.parse(value));

function jsonOf(res, label) {
  eq(res.headers.get('content-type'), 'application/json; charset=utf-8', `${label}: content-type`);
  try { return JSON.parse(res.text); } catch { throw new Error(`${label}: expected JSON, got ${short(res.text)}`); }
}
function expectJsonSuccess(res, label) {
  eq(res.status, 200, `${label}: status`);
  const cc = (res.headers.get('cache-control') ?? '').toLowerCase();
  includes(cc, 'public', `${label}: Cache-Control public`);
  includes(cc, 'max-age=60', `${label}: Cache-Control max-age=60`);
  includes(cc, 'stale-while-revalidate=300', `${label}: Cache-Control stale-while-revalidate=300`);
  return jsonOf(res, label);
}
function expectError(res, { status, code, codes = null, label }) {
  eq(res.status, status, `${label}: status`);
  eq(res.headers.get('content-type'), 'application/json; charset=utf-8', `${label}: content-type`);
  const cc = (res.headers.get('cache-control') ?? '').toLowerCase();
  includes(cc, 'no-store', `${label}: Cache-Control no-store`);
  eq(res.location, null, `${label}: error must not redirect`);
  let body;
  try { body = JSON.parse(res.text); } catch { throw new Error(`${label}: expected JSON error body, got ${short(res.text)}`); }
  ok(body && typeof body === 'object' && body.error && typeof body.error.code === 'string' && typeof body.error.message === 'string', `${label}: error envelope must be {error:{code,message}}; got ${short(body)}`);
  if (codes) ok(codes.includes(body.error.code), `${label}: error.code expected one of ${codes.join('/')}, got ${body.error.code}`);
  else eq(body.error.code, code, `${label}: error.code`);
  return body;
}
function expectRedirect(res, { location, version, channel, label }) {
  eq(res.status, 302, `${label}: status`);
  eq(res.location, location, `${label}: Location`);
  eq(res.headers.get('x-tracker-version'), version, `${label}: X-Tracker-Version`);
  eq(res.headers.get('x-tracker-channel'), channel, `${label}: X-Tracker-Channel`);
  const cc = (res.headers.get('cache-control') ?? '').toLowerCase();
  includes(cc, 'public', `${label}: Cache-Control public`);
  includes(cc, 'max-age=60', `${label}: Cache-Control max-age=60`);
  ok(!cc.includes('no-store'), `${label}: redirect must be cacheable`);
  eq(res.text, '', `${label}: redirect body must be empty`);
}
function expectPlain(res, label) {
  eq(res.status, 200, `${label}: status`);
  eq(res.headers.get('content-type'), 'text/plain; charset=utf-8', `${label}: content-type`);
  const cc = (res.headers.get('cache-control') ?? '').toLowerCase();
  includes(cc, 'public', `${label}: Cache-Control public`);
  includes(cc, 'max-age=60', `${label}: Cache-Control max-age=60`);
  includes(cc, 'stale-while-revalidate=300', `${label}: Cache-Control stale-while-revalidate=300`);
}

const RELEASE_DETAILS = {
  'dsh-v0.4.0-alpha.1': { linux: true, feedReferenced: true, lagHours: 6.4, datedBuilds: [PROBE_BUILD], cdnBuilds: [`nightly|${ALPHA}`, `develop|${ALPHA}`, `nightly|${PROBE_BUILD}`] },
  'dsh-v0.3.0-rc.5': { linux: false, feedReferenced: false, lagHours: null, datedBuilds: [], cdnBuilds: [] },
  'dsh-v0.3.0-rc.4': { linux: true, feedReferenced: false, lagHours: 25, datedBuilds: [HIDDEN_SEED], cdnBuilds: [`nightly|${HIDDEN_SEED}`] },
  'dsh-v0.3.0-rc.3': { linux: true, feedReferenced: false, lagHours: 1, datedBuilds: [ISSUE_BUILD], cdnBuilds: [`nightly|${TAG_BUILD}`, `nightly|${ISSUE_BUILD}`] },
  'dsh-v0.3.0-rc.2': { linux: false, feedReferenced: false, lagHours: null, datedBuilds: [], cdnBuilds: [] },
  'dsh-v0.3.0-rc.1': { linux: false, feedReferenced: false, lagHours: null, datedBuilds: [], cdnBuilds: [] },
};

function dateEquals(actual, expectedIso, label) {
  ok(typeof actual === 'string' && !Number.isNaN(Date.parse(actual)), `${label}: expected parseable date, got ${short(actual)}`);
  eq(Date.parse(actual), Date.parse(expectedIso), `${label}: instant`);
}

function isoEquals(actual, expectedIso, label) {
  ok(typeof actual === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(actual), `${label}: expected ISO timestamp, got ${short(actual)}`);
  eq(Date.parse(actual), Date.parse(expectedIso), `${label}: instant`);
}

async function main() {
  const reporter = createReporter();
  const shotsDir = join(REPO_ROOT, '.scratch', 'screenshots');

  let stack = null;
  const cleanup = async () => {
    if (!stack) return;
    const current = stack;
    stack = null;
    try { await current.stop(); } catch { }
  };
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.once(signal, () => { cleanup().finally(() => process.exit(130)); });
  }

  try {
    try {
      stack = await startE2EStack({ label: 'e2e' });
    } catch (err) {
      reporter.fail('[setup] mock upstream + cf dev + scheduled sync', err?.message ?? String(err));
      reporter.note('browser and API checks skipped because the stack failed to start');
      reporter.summary();
      return 1;
    }
    reporter.pass('[setup] mock upstream + cf dev started, scheduled sync completed', `cf dev ${stack.baseUrl}`);

    const { baseUrl, mock } = stack;
    const origin = new URL(baseUrl).origin;
    const cdnBase = mock.cdnBase;
    const feeds = feedUrls(mock);
    const feedPath = Object.fromEntries(Object.entries(feeds).map(([channel, url]) => [channel, new URL(url).pathname]));
    const alphaPaths = {
      nightly: new URL(buildUrl(mock, 'nightly', ALPHA)).pathname,
      develop: new URL(buildUrl(mock, 'develop', ALPHA)).pathname,
    };

    const v1Responses = [];
    const redirectLocations = [];

    async function call(path, { method = 'GET', headers = {}, redirect = 'manual' } = {}) {
      const res = await fetch(`${baseUrl}${path}`, { method, headers, redirect });
      const text = await res.text();
      const location = res.headers.get('location');
      if (path.startsWith('/v1/')) v1Responses.push({ path, method, status: res.status, headers: res.headers });
      if (res.status >= 300 && res.status < 400 && location) redirectLocations.push(location);
      return { status: res.status, headers: res.headers, text, location };
    }

    await reporter.check('[api] GET /v1/health -> 200 JSON fields + channel versions', async () => {
      const res = await call('/v1/health');
      eq(res.status, 200, 'health status');
      const health = jsonOf(res, 'health');
      eq(health.status, 'ok', 'health.status');
      eq(health.service, 'dsh-desktop-linux-tracker', 'health.service');
      eq(health.version, '1', 'health.version');
      ok(isIso(health.now), `health.now ISO; got ${short(health.now)}`);
      ok(isIso(health.state_updated_at), 'health.state_updated_at ISO');
      deepEq(health.channels, { nightly: ALPHA, develop: ALPHA }, 'health.channels');
      eq(health.state_updated_at, stack.health.state_updated_at, 'health.state_updated_at stable');
      const cc = (res.headers.get('cache-control') ?? '').toLowerCase();
      ok(cc.includes('no-store') || (cc.includes('public') && cc.includes('max-age=60')), `health Cache-Control should be no-store or public cacheable; got ${short(cc)}`);
    });

    await reporter.check('[api] HEAD mirrors GET status/headers with empty body (health, latest, download, versions)', async () => {
      const latest = await call(`${P}/nightly/latest`, { method: 'HEAD' });
      expectPlain(latest, 'HEAD latest');
      eq(latest.text, '', 'HEAD latest body');
      const download = await call(`${P}/nightly/download/latest`, { method: 'HEAD' });
      expectRedirect(download, { location: buildUrl(mock, 'nightly', ALPHA), version: ALPHA, channel: 'nightly', label: 'HEAD download latest' });
      const versions = await call(`${P}/nightly/versions`, { method: 'HEAD' });
      eq(versions.status, 200, 'HEAD versions status');
      eq(versions.headers.get('content-type'), 'application/json; charset=utf-8', 'HEAD versions content-type');
      includes((versions.headers.get('cache-control') ?? '').toLowerCase(), 'max-age=60', 'HEAD versions Cache-Control');
      eq(versions.text, '', 'HEAD versions body');
      const health = await call('/v1/health', { method: 'HEAD' });
      eq(health.status, 200, 'HEAD health status');
      eq(health.headers.get('content-type'), 'application/json; charset=utf-8', 'HEAD health content-type');
      eq(health.text, '', 'HEAD health body');
    });

    await reporter.check('[api] GET nightly/latest -> 200 text/plain, body exactly "0.4.0-alpha.1\\n"', async () => {
      const res = await call(`${P}/nightly/latest`);
      expectPlain(res, 'nightly latest');
      eq(res.text, `${ALPHA}\n`, 'nightly latest body');
    });

    await reporter.check('[api] dev/latest + develop/latest -> same plain-text body', async () => {
      for (const alias of ['dev', 'develop']) {
        const res = await call(`${P}/${alias}/latest`);
        expectPlain(res, `${alias} latest`);
        eq(res.text, `${ALPHA}\n`, `${alias} latest body`);
      }
    });

    await reporter.check('[api] nightly/latest?format=json -> LatestResponse (build, verification, github, mirrors, api, observed_at)', async () => {
      const res = await call(`${P}/nightly/latest?format=json`);
      const body = expectJsonSuccess(res, 'latest json');
      eq(body.channel, 'nightly', 'channel');
      eq(body.version, ALPHA, 'version');
      eq(body.filename, appImageFilename(ALPHA), 'filename');
      eq(body.url, buildUrl(mock, 'nightly', ALPHA), 'url');
      eq(body.download_url, downloadApiUrl(origin, 'nightly', ALPHA), 'download_url');
      eq(body.size, ALPHA_SIZE, 'size');
      eq(body.sha512, ALPHA_SHA512, 'sha512');
      eq(body.release_date, ALPHA_RELEASE_DATE, 'release_date');
      eq(body.staging_percentage, 100, 'staging_percentage');
      eq(body.feed_state, 'current', 'feed_state');
      ok(Array.isArray(body.sources) && body.sources.includes('feed'), `sources must include feed; got ${short(body.sources)}`);
      ok(isIso(body.first_seen_at) && isIso(body.last_seen_at), 'first/last_seen_at ISO');
      eq(body.verification?.status, 'available', 'verification.status');
      eq(body.verification?.http_status, 200, 'verification.http_status');
      isoEquals(body.verification?.last_modified, ALPHA_LAST_MODIFIED, 'verification.last_modified');
      ok(isIso(body.verification?.checked_at), 'verification.checked_at ISO');
      ok(String(body.verification?.etag ?? '').includes('dsh-alpha1-20261223'), `verification.etag; got ${short(body.verification?.etag)}`);
      eq(body.github?.tag, 'dsh-v0.4.0-alpha.1', 'github.tag');
      eq(body.github?.exact, true, 'github.exact');
      eq(body.github?.release_url, releaseUrl('dsh-v0.4.0-alpha.1'), 'github.release_url');
      eq(body.github?.published_at, RELEASES[0].publishedAt, 'github.published_at');
      eq(body.github?.prerelease, true, 'github.prerelease');
      deepEq(body.mirrors, [{ channel: 'develop', url: buildUrl(mock, 'develop', ALPHA), download_url: downloadApiUrl(origin, 'develop', ALPHA) }], 'mirrors');
      ok(isIso(body.observed_at), 'observed_at ISO');
      eq(body.api?.latest, `${origin}${P}/nightly/latest`, 'api.latest');
      eq(body.api?.versions, `${origin}${P}/nightly/versions`, 'api.versions');
      ok(typeof body.api?.download === 'string' && body.api.download.startsWith(`${origin}${P}/nightly/download/`), `api.download absolute nightly download URL; got ${short(body.api?.download)}`);
    });

    await reporter.check('[api] content negotiation: Accept json, format=text override, format=xml -> 400, dev alias canonical', async () => {
      const acceptJson = await call(`${P}/nightly/latest`, { headers: { accept: 'application/json' } });
      const acceptBody = expectJsonSuccess(acceptJson, 'Accept application/json');
      eq(acceptBody.version, ALPHA, 'Accept json version');
      eq(acceptBody.channel, 'nightly', 'Accept json channel');
      const acceptHtml = await call(`${P}/nightly/latest`, { headers: { accept: 'text/html' } });
      expectPlain(acceptHtml, 'Accept text/html');
      eq(acceptHtml.text, `${ALPHA}\n`, 'Accept text/html defaults to plain');
      const forcedText = await call(`${P}/nightly/latest?format=text`, { headers: { accept: 'application/json' } });
      expectPlain(forcedText, 'format=text override');
      eq(forcedText.text, `${ALPHA}\n`, 'format=text body');
      const bad = await call(`${P}/nightly/latest?format=xml`);
      expectError(bad, { status: 400, code: 'invalid_format', label: 'format=xml' });
      const devJson = await call(`${P}/dev/latest?format=json`);
      const devBody = expectJsonSuccess(devJson, 'dev latest json');
      eq(devBody.channel, 'develop', 'dev alias canonical channel');
      eq(devBody.url, buildUrl(mock, 'develop', ALPHA), 'dev alias build url');
      eq(devBody.download_url, downloadApiUrl(origin, 'develop', ALPHA), 'dev alias download_url');
      deepEq(devBody.mirrors.map((m) => m.channel), ['nightly'], 'develop build mirrors nightly');
    });

    await reporter.check('[api] GET nightly/download/latest -> 302 to mock CDN AppImage + headers; following redirect hits mock', async () => {
      const res = await call(`${P}/nightly/download/latest`);
      expectRedirect(res, { location: buildUrl(mock, 'nightly', ALPHA), version: ALPHA, channel: 'nightly', label: 'nightly download latest' });
      const followed = await fetch(buildUrl(mock, 'nightly', ALPHA));
      eq(followed.status, 200, 'following redirect lands on mock CDN 200');
      includes(await followed.text(), 'MOCK-APPIMAGE-BYTES', 'mock AppImage body');
    });

    await reporter.check('[api] develop + dev download/latest -> 302 to develop path, canonical channel header', async () => {
      for (const alias of ['develop', 'dev']) {
        const res = await call(`${P}/${alias}/download/latest`);
        expectRedirect(res, { location: buildUrl(mock, 'develop', ALPHA), version: ALPHA, channel: 'develop', label: `${alias} download latest` });
      }
    });

    await reporter.check('[api] old-version redirects: nightly alpha.1 + seed/tag/issue/probe builds; develop alpha.1', async () => {
      const nightly = [
        [ALPHA, buildUrl(mock, 'nightly', ALPHA)],
        [HIDDEN_SEED, buildUrl(mock, 'nightly', HIDDEN_SEED)],
        [TAG_BUILD, buildUrl(mock, 'nightly', TAG_BUILD)],
        [ISSUE_BUILD, buildUrl(mock, 'nightly', ISSUE_BUILD)],
        [PROBE_BUILD, buildUrl(mock, 'nightly', PROBE_BUILD)],
      ];
      for (const [version, location] of nightly) {
        const res = await call(`${P}/nightly/download/${version}`);
        expectRedirect(res, { location, version, channel: 'nightly', label: `nightly download ${version}` });
      }
      const dev = await call(`${P}/develop/download/${ALPHA}`);
      expectRedirect(dev, { location: buildUrl(mock, 'develop', ALPHA), version: ALPHA, channel: 'develop', label: 'develop download alpha.1' });
      const devAlias = await call(`${P}/dev/download/${ALPHA}`);
      expectRedirect(devAlias, { location: buildUrl(mock, 'develop', ALPHA), version: ALPHA, channel: 'develop', label: 'dev alias download alpha.1' });
    });

    await reporter.check('[api] cross-channel + unknown versions -> 404 version_not_found, never redirect across channels', async () => {
      const cases = [
        [`${P}/develop/download/${HIDDEN_SEED}`, 'develop hidden seed'],
        [`${P}/develop/download/${TAG_BUILD}`, 'develop github-tag build'],
        [`${P}/nightly/download/nope`, 'nightly nope'],
        [`${P}/nightly/download/9.9.9`, 'nightly 9.9.9'],
        [`${P}/nightly/download/0.4.0-alpha.1.99999999.1`, 'nightly untracked dated version'],
      ];
      for (const [path, label] of cases) {
        const res = await call(path);
        expectError(res, { status: 404, code: 'version_not_found', label });
      }
    });

    await reporter.check('[api] traversal/invalid version segments -> 400 invalid_version, no Location, JSON error + CORS', async () => {
      const cases = [
        '%2e%2e%2fetc%2fpasswd',
        '..%2F..%2Fetc%2Fpasswd',
        `${ALPHA}%2F..%2F..%2Fstable`,
        '..%5c..%5cetc%5cpasswd',
        '%3Cscript%3Ealert(1)%3C%2Fscript%3E',
        `${ALPHA}%20`,
        '%252e%252e%252fetc',
        '%2e%2e%2e%2fetc',
      ];
      for (const raw of cases) {
        const res = await call(`${P}/nightly/download/${raw}`);
        expectError(res, { status: 400, code: 'invalid_version', label: `invalid version ${raw}` });
      }
    });

    await reporter.check('[api] query input cannot influence Location (hostile url/redirect params ignored)', async () => {
      const res = await call(`${P}/nightly/download/latest?url=https%3A%2F%2Fevil.example%2Fevil.AppImage&redirect=https%3A%2F%2Fevil.example`);
      expectRedirect(res, { location: buildUrl(mock, 'nightly', ALPHA), version: ALPHA, channel: 'nightly', label: 'download latest with hostile query' });
      const res2 = await call(`${P}/nightly/download/${ALPHA}?url=https%3A%2F%2Fevil.example%2Fevil.AppImage`);
      expectRedirect(res2, { location: buildUrl(mock, 'nightly', ALPHA), version: ALPHA, channel: 'nightly', label: 'download version with hostile query' });
    });

    await reporter.check('[api] GET nightly/versions -> semver desc, alpha.1 current + 4 never-referenced builds with sources/verification/github/mirrors', async () => {
      const res = await call(`${P}/nightly/versions`);
      const body = expectJsonSuccess(res, 'nightly versions');
      eq(body.channel, 'nightly', 'versions.channel');
      eq(body.latest, ALPHA, 'versions.latest');
      eq(body.count, NIGHTLY_VERSIONS.length, 'versions.count');
      deepEq(body.versions.map((b) => b.version), NIGHTLY_VERSIONS, 'versions order');
      for (let i = 1; i < body.versions.length; i += 1) {
        ok(semver.compare(body.versions[i - 1].version, body.versions[i].version) > 0, `versions must be semver desc at index ${i}: ${body.versions[i - 1].version} vs ${body.versions[i].version}`);
      }
      eq(body.feed?.status, 'ok', 'versions.feed.status');
      eq(body.feed?.version, ALPHA, 'versions.feed.version');
      ok(isIso(body.observed_at), 'versions.observed_at ISO');
      for (const build of body.versions) {
        const label = `build ${build.version}`;
        eq(build.channel, 'nightly', `${label} channel`);
        eq(build.filename, appImageFilename(build.version), `${label} filename`);
        eq(build.url, buildUrl(mock, 'nightly', build.version), `${label} url`);
        eq(build.download_url, downloadApiUrl(origin, 'nightly', build.version), `${label} download_url`);
        eq(build.size, BUILD_SIZE[build.version], `${label} size`);
        eq(build.verification?.status, 'available', `${label} verification.status`);
        eq(build.verification?.http_status, 200, `${label} verification.http_status`);
        isoEquals(build.verification?.last_modified, BUILD_LAST_MODIFIED[build.version], `${label} verification.last_modified`);
        ok(isIso(build.verification?.checked_at), `${label} verification.checked_at ISO`);
        ok(typeof build.verification?.etag === 'string' && build.verification.etag.length > 0, `${label} verification.etag recorded`);
        ok(isIso(build.first_seen_at) && isIso(build.last_seen_at), `${label} first/last_seen_at ISO`);
        if (build.version === ALPHA) {
          eq(build.feed_state, 'current', `${label} feed_state`);
          eq(build.sha512, ALPHA_SHA512, `${label} sha512`);
          eq(build.release_date, ALPHA_RELEASE_DATE, `${label} release_date`);
          eq(build.staging_percentage, 100, `${label} staging_percentage`);
          ok(Array.isArray(build.sources) && build.sources.includes('feed'), `${label} sources include feed; got ${short(build.sources)}`);
          deepEq(build.mirrors, [{ channel: 'develop', url: buildUrl(mock, 'develop', ALPHA), download_url: downloadApiUrl(origin, 'develop', ALPHA) }], `${label} mirrors`);
        } else {
          eq(build.feed_state, 'never-referenced', `${label} feed_state`);
          eq(build.sha512, null, `${label} sha512 null`);
          eq(build.release_date, null, `${label} release_date null`);
          eq(build.staging_percentage, null, `${label} staging_percentage null`);
          deepEq(build.mirrors, [], `${label} mirrors empty`);
          for (const expectedSource of SOURCE_BY_VERSION[build.version] ?? []) {
            ok(Array.isArray(build.sources) && build.sources.includes(expectedSource), `${label} sources must include ${expectedSource}; got ${short(build.sources)}`);
          }
        }
        const gh = HIDDEN_GITHUB[build.version];
        ok(build.github && typeof build.github === 'object', `${label} github link present`);
        eq(build.github.tag, gh.tag, `${label} github.tag`);
        eq(build.github.exact, gh.exact, `${label} github.exact`);
        eq(build.github.published_at, gh.publishedAt, `${label} github.published_at`);
        eq(build.github.release_url, releaseUrl(gh.tag), `${label} github.release_url`);
        eq(build.github.prerelease, true, `${label} github.prerelease`);
      }
      const union = new Set(body.versions.flatMap((b) => b.sources ?? []));
      for (const source of ALL_SOURCES) ok(union.has(source), `nightly sources union must include ${source}; got ${short([...union])}`);
    });

    await reporter.check('[api] GET develop/versions + dev/versions -> only alpha.1, mirror nightly, valid download links', async () => {
      for (const alias of ['develop', 'dev']) {
        const res = await call(`${P}/${alias}/versions`);
        const body = expectJsonSuccess(res, `${alias} versions`);
        eq(body.channel, 'develop', `${alias} canonical channel`);
        eq(body.latest, ALPHA, `${alias} latest`);
        eq(body.count, 1, `${alias} count`);
        deepEq(body.versions.map((b) => b.version), [ALPHA], `${alias} versions`);
        const build = body.versions[0];
        eq(build.url, buildUrl(mock, 'develop', ALPHA), `${alias} build url`);
        eq(build.download_url, downloadApiUrl(origin, 'develop', ALPHA), `${alias} download_url`);
        eq(build.feed_state, 'current', `${alias} feed_state`);
        eq(build.sha512, ALPHA_SHA512, `${alias} sha512`);
        eq(build.github?.tag, 'dsh-v0.4.0-alpha.1', `${alias} github tag`);
        eq(build.github?.exact, true, `${alias} github exact`);
        deepEq(build.mirrors, [{ channel: 'nightly', url: buildUrl(mock, 'nightly', ALPHA), download_url: downloadApiUrl(origin, 'nightly', ALPHA) }], `${alias} mirrors`);
        eq(body.feed?.status, 'ok', `${alias} feed status`);
      }
    });

    let overview = null;
    await reporter.check('[api] GET overview + base -> site/channels/feeds/builds/hidden/github/stats/sync/api', async () => {
      const res = await call(`${P}/overview`);
      const body = expectJsonSuccess(res, 'overview');
      overview = body;
      const baseRes = await call(P);
      const baseBody = expectJsonSuccess(baseRes, 'base');
      eq(baseBody.state_updated_at, body.state_updated_at, 'overview and base share state_updated_at');
      eq(baseBody.stats?.stored_source, 'kv', 'base stored_source');

      eq(body.site?.name, SITE_NAME, 'site.name');
      eq(body.site?.unofficial, true, 'site.unofficial');
      eq(body.site?.disclaimer, DISCLAIMER, 'site.disclaimer');
      eq(body.site?.disclaimer_en, DISCLAIMER_EN, 'site.disclaimer_en');
      eq(body.site?.upstream_site, UPSTREAM_SITE_URL, 'site.upstream_site');
      eq(body.site?.upstream_repo, UPSTREAM_REPO_URL, 'site.upstream_repo');
      ok(isIso(body.generated_at), 'generated_at ISO');
      ok(isIso(body.state_updated_at), 'state_updated_at ISO');
      eq(body.state_updated_at, stack.health.state_updated_at, 'state_updated_at matches health snapshot');

      deepEq(Object.keys(body.channels).toSorted(), ['develop', 'nightly'], 'channels keys');
      for (const channel of ['nightly', 'develop']) {
        const view = body.channels[channel];
        eq(view.channel, channel, `${channel} channel`);
        eq(view.latest?.version, ALPHA, `${channel} latest version`);
        eq(view.latest?.channel, channel, `${channel} latest channel`);
        eq(view.latest?.url, buildUrl(mock, channel, ALPHA), `${channel} latest url`);
        eq(view.latest?.download_url, downloadApiUrl(origin, channel, ALPHA), `${channel} latest download_url`);
        eq(view.feed?.status, 'ok', `${channel} feed status`);
        eq(view.count, (channel === 'nightly' ? NIGHTLY_VERSIONS : DEVELOP_VERSIONS).length, `${channel} count`);
        deepEq(view.versions.map((b) => b.version), channel === 'nightly' ? NIGHTLY_VERSIONS : DEVELOP_VERSIONS, `${channel} versions order`);
        eq(view.api?.latest, `${origin}${P}/${channel}/latest`, `${channel} api.latest`);
        eq(view.api?.latest_json, `${origin}${P}/${channel}/latest?format=json`, `${channel} api.latest_json`);
        eq(view.api?.download_latest, `${origin}${P}/${channel}/download/latest`, `${channel} api.download_latest`);
        eq(view.api?.download_version, `${origin}${P}/${channel}/download/{version}`, `${channel} api.download_version`);
        eq(view.api?.versions, `${origin}${P}/${channel}/versions`, `${channel} api.versions`);
        eq(view.api?.channel, `${origin}${P}/${channel}`, `${channel} api.channel`);
      }

      deepEq(Object.keys(body.feeds).toSorted(), ['develop', 'nightly', 'stable'], 'feeds keys');
      for (const channel of ['nightly', 'develop']) {
        const feed = body.feeds[channel];
        eq(feed.channel, channel, `${channel} feed.channel`);
        eq(feed.url, feeds[channel], `${channel} feed.url`);
        eq(feed.status, 'ok', `${channel} feed.status`);
        eq(feed.http_status, 200, `${channel} feed.http_status`);
        eq(feed.version, ALPHA, `${channel} feed.version`);
        eq(feed.release_date, ALPHA_RELEASE_DATE, `${channel} feed.release_date`);
        eq(feed.staging_percentage, 100, `${channel} feed.staging_percentage`);
        ok(isIso(feed.fetched_at), `${channel} feed.fetched_at ISO`);
        dateEquals(feed.last_modified, FEED_LAST_MODIFIED, `${channel} feed.last_modified`);
        ok(String(feed.etag ?? '').includes('dsh-feed-20261223'), `${channel} feed.etag; got ${short(feed.etag)}`);
        eq(feed.error, null, `${channel} feed.error`);
        const file = (feed.files ?? []).find((f) => f.url === buildUrl(mock, channel, ALPHA));
        ok(file, `${channel} feed.files should include ${buildUrl(mock, channel, ALPHA)}; got ${short((feed.files ?? []).map((f) => f.url))}`);
        eq(file.sha512, ALPHA_SHA512, `${channel} feed file sha512`);
        eq(file.size, ALPHA_SIZE, `${channel} feed file size`);
      }
      const stable = body.feeds.stable;
      eq(stable.channel, 'stable', 'stable feed.channel');
      eq(stable.url, feeds.stable, 'stable feed.url');
      eq(stable.status, 'missing', 'stable feed.status');
      eq(stable.http_status, 404, 'stable feed.http_status');
      eq(stable.version, null, 'stable feed.version');
      eq(stable.release_date, null, 'stable feed.release_date');
      deepEq(stable.files, [], 'stable feed.files empty');

      deepEq(body.builds.map((b) => `${b.channel}|${b.version}`), [
        ...NIGHTLY_VERSIONS.map((v) => `nightly|${v}`), ...DEVELOP_VERSIONS.map((v) => `develop|${v}`),
      ], 'builds order (channel then semver desc)');
      eq(body.builds.length, 6, 'builds count');
      for (const build of body.builds) {
        eq(build.download_url, downloadApiUrl(origin, build.channel, build.version), `builds ${build.channel} ${build.version} download_url`);
        eq(build.url, buildUrl(mock, build.channel, build.version), `builds ${build.channel} ${build.version} url`);
      }

      deepEq(body.hidden_builds.map((b) => b.version), HIDDEN_BUILD_VERSIONS, 'hidden_builds order (semver desc then channel)');
      for (const build of body.hidden_builds) {
        eq(build.feed_state, 'never-referenced', `hidden ${build.version} feed_state`);
        eq(build.verification?.status, 'available', `hidden ${build.version} verification`);
        ok(Array.isArray(build.sources) && build.sources.length > 0, `hidden ${build.version} sources`);
        eq(build.download_url, downloadApiUrl(origin, build.channel, build.version), `hidden ${build.version} download_url`);
      }

      ok(body.github && typeof body.github === 'object', 'overview.github present');
      eq(body.github.repo, REPO, 'github.repo');
      ok(isIso(body.github.fetched_at), 'github.fetched_at ISO');
      eq(body.github.releases.length, RELEASES.length, 'github.releases length');
      deepEq(body.github.releases.map((r) => r.tag), RELEASES.map((r) => r.tag), 'github release order (newest first)');
      for (const exp of RELEASES) {
        const rel = body.github.releases.find((r) => r.tag === exp.tag);
        ok(rel, `release ${exp.tag} missing`);
        const details = RELEASE_DETAILS[exp.tag];
        eq(rel.version, exp.version, `${exp.tag} version`);
        eq(rel.name, exp.name, `${exp.tag} name`);
        eq(rel.prerelease, true, `${exp.tag} prerelease`);
        eq(rel.draft, false, `${exp.tag} draft`);
        eq(rel.published_at, exp.publishedAt, `${exp.tag} published_at`);
        eq(rel.created_at, exp.createdAt, `${exp.tag} created_at`);
        eq(rel.html_url, releaseUrl(exp.tag), `${exp.tag} html_url`);
        eq(rel.assets_count, 0, `${exp.tag} assets_count`);
        eq(rel.linux_appimage, details.linux, `${exp.tag} linux_appimage`);
        eq(rel.feed_referenced, details.feedReferenced, `${exp.tag} feed_referenced`);
        eq(rel.lag_hours, details.lagHours, `${exp.tag} lag_hours`);
        deepEq(rel.dated_builds, details.datedBuilds, `${exp.tag} dated_builds`);
        deepEq(rel.cdn_builds.map((b) => `${b.channel}|${b.version}`).toSorted(), details.cdnBuilds.slice().toSorted(), `${exp.tag} cdn_builds`);
        for (const cdn of rel.cdn_builds) {
          eq(cdn.download_url, downloadApiUrl(origin, cdn.channel, cdn.version), `${exp.tag} ${cdn.channel} ${cdn.version} download_url`);
          eq(cdn.url, buildUrl(mock, cdn.channel, cdn.version), `${exp.tag} ${cdn.channel} ${cdn.version} url`);
          eq(cdn.status, 'available', `${exp.tag} ${cdn.channel} ${cdn.version} status`);
          eq(cdn.feed_state, cdn.version === ALPHA ? 'current' : 'never-referenced', `${exp.tag} ${cdn.channel} ${cdn.version} feed_state`);
          eq(cdn.size, BUILD_SIZE[cdn.version], `${exp.tag} ${cdn.channel} ${cdn.version} size`);
          isoEquals(cdn.last_modified, BUILD_LAST_MODIFIED[cdn.version], `${exp.tag} ${cdn.channel} ${cdn.version} last_modified`);
        }
      }

      const stats = body.stats;
      eq(stats.total_builds, 6, 'stats.total_builds');
      eq(stats.hidden_builds, 4, 'stats.hidden_builds');
      eq(stats.releases, RELEASES.length, 'stats.releases');
      eq(stats.releases_with_linux_appimage, 3, 'stats.releases_with_linux_appimage');
      eq(stats.latest_nightly, ALPHA, 'stats.latest_nightly');
      eq(stats.latest_develop, ALPHA, 'stats.latest_develop');
      ok(Array.isArray(stats.hidden_versions), 'stats.hidden_versions array');
      eq(stats.hidden_versions.length, 4, 'stats.hidden_versions unique count');
      deepEq([...stats.hidden_versions].toSorted(), [...HIDDEN_BUILD_VERSIONS].toSorted(), 'stats.hidden_versions set');
      eq(stats.stored_source, 'kv', 'stats.stored_source (scheduled sync persisted to KV)');

      const sync = body.sync;
      ok(sync && typeof sync === 'object', 'overview.sync present');
      eq(sync.trigger, 'scheduled', 'sync.trigger');
      ok(isIso(sync.started_at) && isIso(sync.finished_at), 'sync start/finish ISO');
      ok(Date.parse(sync.finished_at) >= Date.parse(sync.started_at), 'sync.finished_at >= started_at');
      eq(sync.feeds.length, 3, 'sync.feeds length');
      const syncFeeds = Object.fromEntries(sync.feeds.map((f) => [f.channel, f]));
      deepEq(syncFeeds.nightly, { channel: 'nightly', status: 'ok', version: ALPHA }, 'sync nightly feed');
      deepEq(syncFeeds.develop, { channel: 'develop', status: 'ok', version: ALPHA }, 'sync develop feed');
      deepEq(syncFeeds.stable, { channel: 'stable', status: 'missing', version: null }, 'sync stable feed');
      eq(sync.github?.ok, true, 'sync.github.ok');
      eq(sync.github?.releases, RELEASES.length, 'sync.github.releases');
      eq(sync.github?.error, null, 'sync.github.error');
      eq(sync.probes?.attempted, 20, 'sync.probes.attempted');
      eq(sync.probes?.found, 4, 'sync.probes.found');
      eq(sync.probes?.budget, 20, 'sync.probes.budget');
      ok(Array.isArray(sync.new_versions), 'sync.new_versions array');
      deepEq([...sync.new_versions].toSorted(), [ALPHA, HIDDEN_SEED, TAG_BUILD, ISSUE_BUILD, PROBE_BUILD].toSorted(), 'sync.new_versions set');
      deepEq(sync.missing_versions, [], 'sync.missing_versions empty');
      deepEq(sync.errors, [], 'sync.errors empty');

      const api = body.api;
      eq(api?.base, `${origin}${P}`, 'api.base');
      eq(api?.overview, `${origin}${P}/overview`, 'api.overview');
      eq(api?.github, `${origin}${P}/github`, 'api.github');
      eq(api?.health, `${origin}/v1/health`, 'api.health');
      eq(api?.latest, `${origin}${P}/{channel}/latest`, 'api.latest template');
      eq(api?.download_latest, `${origin}${P}/{channel}/download/latest`, 'api.download_latest template');
      eq(api?.download_version, `${origin}${P}/{channel}/download/{version}`, 'api.download_version template');
      eq(api?.versions, `${origin}${P}/{channel}/versions`, 'api.versions template');
    });

    await reporter.check('[api] GET feeds -> FeedsResponse (nightly/develop ok, stable missing 404) matching overview.feeds', async () => {
      const res = await call(`${P}/feeds`);
      const body = expectJsonSuccess(res, 'feeds');
      ok(isIso(body.observed_at), 'feeds.observed_at ISO');
      deepEq(Object.keys(body.feeds).toSorted(), ['develop', 'nightly', 'stable'], 'feeds keys');
      deepEq(body.feeds, overview.feeds, 'feeds matches overview.feeds');
    });

    await reporter.check('[api] GET github + GET /v1/github/releases -> ReleasesResponse matching overview.github', async () => {
      for (const path of [`${P}/github`, '/v1/github/releases']) {
        const res = await call(path);
        const body = expectJsonSuccess(res, `GET ${path}`);
        ok(isIso(body.fetched_at), `${path} fetched_at ISO`);
        eq(body.repo, REPO, `${path} repo`);
        deepEq(body.releases, overview.github.releases, `${path} releases match overview`);
      }
    });

    await reporter.check('[api] GET nightly/develop/dev channel views -> ChannelView shape, canonical alias, absolute api links', async () => {
      for (const [alias, canonical] of [['nightly', 'nightly'], ['develop', 'develop'], ['dev', 'develop']]) {
        const res = await call(`${P}/${alias}`);
        const body = expectJsonSuccess(res, `channel ${alias}`);
        eq(body.channel, canonical, `${alias} channel`);
        eq(body.latest?.version, ALPHA, `${alias} latest version`);
        eq(body.latest?.download_url, downloadApiUrl(origin, canonical, ALPHA), `${alias} latest download_url`);
        eq(body.feed?.status, 'ok', `${alias} feed status`);
        eq(body.count, canonical === 'nightly' ? NIGHTLY_VERSIONS.length : 1, `${alias} count`);
        deepEq(body.versions.map((b) => b.version), canonical === 'nightly' ? NIGHTLY_VERSIONS : [ALPHA], `${alias} versions order`);
        eq(body.api?.latest, `${origin}${P}/${canonical}/latest`, `${alias} api.latest`);
        eq(body.api?.channel, `${origin}${P}/${canonical}`, `${alias} api.channel`);
        eq(body.api?.download_version, `${origin}${P}/${canonical}/download/{version}`, `${alias} api.download_version`);
      }
    });

    await reporter.check('[api] stable/beta -> 404 channel_unavailable; bogus -> 404 unknown_channel + valid_channels', async () => {
      for (const path of [`${P}/stable/latest`, `${P}/stable/download/latest`, `${P}/stable/versions`, `${P}/stable`]) {
        const res = await call(path);
        const body = expectError(res, { status: 404, code: 'channel_unavailable', label: `stable ${path}` });
        includes(body.error.message, 'stable', `stable error message (${path})`);
      }
      const beta = await call(`${P}/beta/latest`);
      expectError(beta, { status: 404, code: 'channel_unavailable', label: 'beta latest' });
      for (const path of [`${P}/bogus/latest`, `${P}/bogus/download/latest`, `${P}/bogus/versions`, `${P}/bogus`]) {
        const res = await call(path);
        const body = expectError(res, { status: 404, code: 'unknown_channel', label: `bogus ${path}` });
        deepEq(body.error.valid_channels, ['nightly', 'develop', 'dev'], `valid_channels (${path})`);
      }
    });

    await reporter.check('[api] POST/PUT/PATCH/DELETE on matched routes -> 405 method_not_allowed + Allow: GET, HEAD, OPTIONS', async () => {
      const cases = [
        ['POST', `${P}/nightly/latest`],
        ['PUT', `${P}/overview`],
        ['DELETE', '/v1/health'],
        ['PATCH', `${P}/nightly/download/latest`],
        ['POST', `${P}/feeds`],
      ];
      for (const [method, path] of cases) {
        const res = await call(path, { method });
        expectError(res, { status: 405, code: 'method_not_allowed', label: `${method} ${path}` });
        const allow = res.headers.get('allow');
        ok(typeof allow === 'string' && allow.length > 0, `${method} ${path}: missing Allow header`);
        const tokens = allow.split(',').map((s) => s.trim()).toSorted();
        deepEq(tokens, ['GET', 'HEAD', 'OPTIONS'], `${method} ${path}: Allow header`);
      }
    });

    await reporter.check('[api] OPTIONS on /v1 routes -> 204 empty body + CORS', async () => {
      const paths = [`${P}/nightly/latest`, `${P}/overview`, '/v1/health', '/v1/github/releases', '/v1/nope'];
      for (const path of paths) {
        const res = await call(path, { method: 'OPTIONS' });
        eq(res.status, 204, `OPTIONS ${path} status`);
        eq(res.text, '', `OPTIONS ${path} body`);
      }
    });

    await reporter.check('[api] unknown /v1 paths -> 404 JSON not_found (no HTML fallback)', async () => {
      const paths = ['/v1/nope', `${P}/nightly/latest/extra`, `${P}/nightly/unknown`, '/v1/github/other', `${P}/nightly/download/`];
      for (const path of paths) {
        const res = await call(path);
        expectError(res, { status: 404, code: 'not_found', label: `GET ${path}` });
      }
    });

    const phase1Requests = mock.requests.slice();
    const expectedQueue = expectedProbeQueue(mock);
    const categories = (list) => {
      const out = { feeds: [], appImageHead: [], appImageGet: [], releases: [], tags: [], search: [], other: [] };
      for (const r of list) {
        if (r.path.startsWith('/dsh-desk/feeds/')) out.feeds.push(r);
        else if (r.method === 'HEAD' && r.path.startsWith('/dsh-desk/bin/')) out.appImageHead.push(r);
        else if (r.method === 'GET' && r.path.startsWith('/dsh-desk/bin/')) out.appImageGet.push(r);
        else if (r.path === `/repos/${REPO}/releases`) out.releases.push(r);
        else if (r.path === `/repos/${REPO}/tags`) out.tags.push(r);
        else if (r.path === '/search/issues') out.search.push(r);
        else out.other.push(r);
      }
      return out;
    };
    const phase1 = categories(phase1Requests);
    const probePaths = phase1.appImageHead.filter((r) => ![alphaPaths.nightly, alphaPaths.develop].includes(r.path)).map((r) => r.path);
    const expectedFirst20 = expectedQueue.slice(0, 20).map((q) => q.path);

    await reporter.check('[mock] feeds fetched once each (nightly/develop 200, stable 404) with yaml accept + no-cache', async () => {
      eq(phase1.feeds.length, 3, 'feed request count');
      deepEq(phase1.feeds.map((r) => r.path).toSorted(), [feedPath.nightly, feedPath.develop, feedPath.stable].toSorted(), 'feed paths');
      for (const r of phase1.feeds) {
        eq(r.method, 'GET', `feed ${r.path} method`);
        includes((r.headers.accept ?? '').toLowerCase(), 'yaml', `feed ${r.path} Accept header`);
        includes((r.headers['cache-control'] ?? '').toLowerCase(), 'no-cache', `feed ${r.path} Cache-Control`);
      }
    });

    await reporter.check('[mock] latest builds verified with HEAD exactly once per channel; probe budget 20 consumed in deterministic order', async () => {
      eq(phase1.appImageHead.filter((r) => r.path === alphaPaths.nightly).length, 1, 'nightly latest HEAD count');
      eq(phase1.appImageHead.filter((r) => r.path === alphaPaths.develop).length, 1, 'develop latest HEAD count');
      eq(probePaths.length, 20, 'discovery probe HEAD count');
      deepEq(probePaths, expectedFirst20, 'probe candidate order (contract §2.1 step 7)');
      eq(new Set(probePaths).size, probePaths.length, 'probe candidates deduped');
      for (const path of probePaths) ok(path.startsWith('/dsh-desk/bin/linux-x64/'), `probe path inside CDN bin dir: ${path}`);
    });

    await reporter.check('[mock] GitHub: 1 releases call (per_page=100), <=1 tags call, 1 search call (per_page=20, default query), correct headers', async () => {
      eq(phase1.releases.length, 1, 'releases call count (single scheduled sync)');
      const releasesCall = phase1.releases[0];
      eq(releasesCall.method, 'GET', 'releases method');
      eq(releasesCall.query.per_page, '100', 'releases per_page');
      ok(phase1.tags.length <= 1, `tags call count <= 1; got ${phase1.tags.length}`);
      if (phase1.tags.length === 1) eq(phase1.tags[0].query.per_page, '100', 'tags per_page');
      eq(phase1.search.length, 1, 'search call count');
      const searchCall = phase1.search[0];
      eq(searchCall.query.per_page, '20', 'search per_page');
      includes(searchCall.query.q ?? '', 'download.deepseek.com/dsh-desk/bin/linux-x64', 'search q (default GITHUB_SEARCH_QUERY)');
      for (const r of [...phase1.releases, ...phase1.tags, ...phase1.search]) {
        includes((r.headers.accept ?? '').toLowerCase(), 'application/vnd.github+json', `${r.path} Accept header`);
        eq(r.headers['user-agent'], 'dsh-desktop-linux-tracker', `${r.path} User-Agent`);
        eq(r.headers.authorization === undefined, true, `${r.path} must not send Authorization without GITHUB_TOKEN`);
      }
    });

    await reporter.check('[mock] total network calls per sync <= 45; no stray requests; no duplicate probe HEADs', async () => {
      const workerCalls = phase1Requests.length - phase1.appImageGet.length;
      const expectedCalls = 3 + 2 + 20 + 1 + phase1.tags.length + 1;
      eq(workerCalls, expectedCalls, `worker calls = feeds 3 + latest HEAD 2 + probes 20 + releases 1 + tags ${phase1.tags.length} + search 1`);
      ok(workerCalls <= 45, `worker calls ${workerCalls} must be <= 45 per sync`);
      eq(phase1.other.length, 0, `stray mock requests: ${short(phase1.other.map((r) => `${r.method} ${r.path}`))}`);
      eq(phase1.appImageGet.length, 1, 'only the explicit redirect-follow GET touches the mock AppImage');
    });

    try {
      await runBrowserSmoke({ baseUrl, root: REPO_ROOT, screenshotsDir: shotsDir, reporter });
    } catch (err) {
      reporter.fail('[browser] browser smoke fatal error', err?.stack ?? err?.message ?? String(err));
    }

    const beforeStateUpdatedAt = stack.health.state_updated_at;
    const phase1Count = mock.requests.length;
    mock.setUnavailable(new URL(buildUrl(mock, 'nightly', HIDDEN_SEED)).pathname);
    let overview2 = null;
    let phase2Error = null;
    try {
      const second = await triggerScheduled(baseUrl);
      eq(second.status, 200, 'second scheduled trigger status');
      ok(second.ok, 'second scheduled trigger success');
      await waitForSynced(baseUrl, { timeoutMs: 45000, afterStateUpdatedAt: beforeStateUpdatedAt });
      const res2 = await fetch(`${baseUrl}${OVERVIEW_PATH}`);
      eq(res2.status, 200, 'overview status after second sync');
      overview2 = await res2.json();
    } catch (err) {
      phase2Error = err;
    }
    await reporter.check('[reverify] second scheduled sync completes after hidden seed turns 404', async () => {
      ok(!phase2Error, phase2Error?.message ?? 'second sync failed');
      ok(overview2, 'second overview missing');
      ok(Date.parse(overview2.state_updated_at) > Date.parse(beforeStateUpdatedAt), 'state_updated_at advanced');
    });

    await reporter.check('[reverify] hidden seed -> missing; download 404 version_unavailable; fallbacks intact; sync.missing_versions', async () => {
      ok(overview2, 'second overview missing (second sync did not complete)');
      const versionsRes = await call(`${P}/nightly/versions`);
      const versionsBody = expectJsonSuccess(versionsRes, 'nightly versions after reverify');
      const seed = versionsBody.versions.find((b) => b.version === HIDDEN_SEED);
      ok(seed, `hidden seed should remain tracked in versions; got ${short(versionsBody.versions.map((b) => b.version))}`);
      eq(seed.feed_state, 'never-referenced', 'seed feed_state');
      eq(seed.verification?.status, 'missing', 'seed verification.status');
      eq(seed.verification?.http_status, 404, 'seed verification.http_status');
      ok(isIso(seed.verification?.checked_at) && Date.parse(seed.verification.checked_at) > Date.parse(beforeStateUpdatedAt), 'seed verification.checked_at refreshed');
      for (const version of [PROBE_BUILD, ISSUE_BUILD, TAG_BUILD]) {
        const other = versionsBody.versions.find((b) => b.version === version);
        ok(other, `hidden build ${version} missing after reverify`);
        eq(other.verification?.status, 'available', `${version} must stay available after reverify (mock HEAD 200)`);
        eq(other.verification?.http_status, 200, `${version} verification.http_status`);
        ok(isIso(other.verification?.checked_at) && Date.parse(other.verification.checked_at) > Date.parse(beforeStateUpdatedAt), `${version} verification.checked_at refreshed by reverify`);
      }
      const dl = await call(`${P}/nightly/download/${HIDDEN_SEED}`);
      expectError(dl, { status: 404, code: 'version_unavailable', label: 'download missing seed' });
      eq(overview2.hidden_builds.length, 3, 'hidden_builds count after seed missing');
      ok(!overview2.hidden_builds.some((b) => b.version === HIDDEN_SEED), 'hidden_builds excludes missing seed');
      deepEq(overview2.hidden_builds.map((b) => b.version), [PROBE_BUILD, ISSUE_BUILD, TAG_BUILD], 'hidden_builds order after reverify');
      eq(overview2.stats.total_builds, 6, 'total_builds unchanged');
      eq(overview2.stats.hidden_builds, 3, 'stats.hidden_builds');
      deepEq([...overview2.stats.hidden_versions].toSorted(), [PROBE_BUILD, ISSUE_BUILD, TAG_BUILD].toSorted(), 'stats.hidden_versions');
      eq(overview2.stats.latest_nightly, ALPHA, 'stats.latest_nightly unaffected');
      eq(overview2.stats.latest_develop, ALPHA, 'stats.latest_develop unaffected');
      eq(overview2.stats.stored_source, 'kv', 'stored_source still kv');
      const latestText = await call(`${P}/nightly/latest`);
      expectPlain(latestText, 'nightly latest after reverify');
      eq(latestText.text, `${ALPHA}\n`, 'nightly latest still alpha');
      const dlLatest = await call(`${P}/nightly/download/latest`);
      expectRedirect(dlLatest, { location: buildUrl(mock, 'nightly', ALPHA), version: ALPHA, channel: 'nightly', label: 'download latest after reverify' });
      const dlAlpha = await call(`${P}/nightly/download/${ALPHA}`);
      expectRedirect(dlAlpha, { location: buildUrl(mock, 'nightly', ALPHA), version: ALPHA, channel: 'nightly', label: 'download alpha after reverify' });
      const sync2 = overview2.sync;
      eq(sync2?.trigger, 'scheduled', 'second sync trigger');
      ok(Array.isArray(sync2?.missing_versions) && sync2.missing_versions.includes(HIDDEN_SEED), `sync.missing_versions should include ${HIDDEN_SEED}; got ${short(sync2?.missing_versions)}`);
      deepEq(sync2?.probes, { attempted: 20, found: 0, budget: 20 }, 'second sync probes (next 20 dated candidates, all 404)');
      deepEq(sync2?.new_versions, [], 'second sync new_versions');
      deepEq(sync2?.errors, [], 'second sync errors');
      eq(sync2?.github?.ok, true, 'second sync github.ok');
      eq(sync2?.github?.releases, RELEASES.length, 'second sync github.releases');
    });

    await reporter.check('[reverify] second sync requests: 20 continued dated probes + 4 reverify HEADs + feeds/github, <= 45', async () => {
      ok(!phase2Error, 'second sync did not complete');
      const phase2 = mock.requests.slice(phase1Count);
      const cats = categories(phase2);
      const expectedNext20 = expectedQueue.slice(20, 40).map((q) => q.path);
      const hiddenPaths = HIDDEN_BUILD_VERSIONS.map((v) => new URL(buildUrl(mock, 'nightly', v)).pathname);
      const reverifyHeads = cats.appImageHead.filter((r) => hiddenPaths.includes(r.path)).map((r) => r.path);
      const probeHeads = cats.appImageHead.filter((r) => !hiddenPaths.includes(r.path) && ![alphaPaths.nightly, alphaPaths.develop].includes(r.path)).map((r) => r.path);
      const latestHeads = cats.appImageHead.filter((r) => [alphaPaths.nightly, alphaPaths.develop].includes(r.path)).map((r) => r.path);
      eq(probeHeads.length, 20, 'second sync probe HEAD count');
      deepEq(probeHeads, expectedNext20, 'second sync probe candidates continue deterministic queue');
      eq(new Set(probeHeads).size, probeHeads.length, 'second sync probes deduped');
      deepEq([...new Set(reverifyHeads)].toSorted(), [...hiddenPaths].toSorted(), 'reverify covers the 4 hidden builds');
      eq(reverifyHeads.length, 4, 'exactly 4 reverify HEADs');
      deepEq(latestHeads.toSorted(), [alphaPaths.develop, alphaPaths.nightly].toSorted(), 'latest builds re-verified once each');
      eq(cats.feeds.length, 3, 'second sync feed count');
      eq(cats.releases.length, 1, 'second sync releases count');
      eq(cats.releases[0]?.headers['if-none-match'], '"gh-releases-page-1"', 'second sync releases conditional header');
      eq(cats.search.length, 1, 'second sync search count');
      ok(cats.tags.length <= 1, 'second sync tags count <= 1');
      eq(cats.other.length, 0, `second sync stray mock requests: ${short(cats.other.map((r) => `${r.method} ${r.path}`))}`);
      eq(cats.appImageGet.length, 0, 'second sync does not GET AppImages');
      const total = phase2.length;
      eq(total, 3 + 2 + 20 + 4 + 1 + cats.tags.length + 1, 'second sync total worker calls');
      ok(total <= 45, `second sync network calls ${total} must be <= 45`);
    });

    await reporter.check('[api] every /v1 response carries CORS + security headers', async () => {
      const violations = [];
      for (const r of v1Responses) {
        const h = r.headers;
        const at = `${r.method} ${r.path} -> ${r.status}`;
        if (h.get('access-control-allow-origin') !== '*') violations.push(`${at}: Access-Control-Allow-Origin=${short(h.get('access-control-allow-origin'))}`);
        const expose = (h.get('access-control-expose-headers') ?? '').toLowerCase();
        for (const token of ['location', 'x-tracker-version', 'x-tracker-channel']) if (!expose.includes(token)) violations.push(`${at}: Expose-Headers missing ${token}`);
        const methods = h.get('access-control-allow-methods') ?? '';
        for (const token of ['GET', 'HEAD', 'OPTIONS']) if (!methods.includes(token)) violations.push(`${at}: Allow-Methods missing ${token}`);
        const allowHeaders = (h.get('access-control-allow-headers') ?? '').toLowerCase();
        for (const token of ['accept', 'content-type']) if (!allowHeaders.includes(token)) violations.push(`${at}: Allow-Headers missing ${token}`);
        if (h.get('x-content-type-options') !== 'nosniff') violations.push(`${at}: X-Content-Type-Options=${short(h.get('x-content-type-options'))}`);
      }
      eq(violations.length, 0, `${v1Responses.length} /v1 responses checked; violations: ${short(violations, 1600)}`);
      return `${v1Responses.length} responses`;
    });

    await reporter.check('[api] every redirect Location targets the configured mock CDN only; no hostile query/path target', async () => {
      ok(redirectLocations.length >= 10, `expected redirects, saw ${redirectLocations.length}`);
      const bad = redirectLocations.filter((loc) => !loc.startsWith(`${cdnBase}/`));
      eq(bad.length, 0, `Locations outside ${cdnBase}/: ${short(bad, 1200)}`);
      const evil = redirectLocations.filter((loc) => /evil\.example|etc\/passwd|static/i.test(loc));
      eq(evil.length, 0, `hostile Locations: ${short(evil, 1200)}`);
      return `${redirectLocations.length} redirects`;
    });

    await reporter.check('[static] GET / -> 200 text/html with #root, zh-CN, title, viewport, no external assets', async () => {
      const res = await call('/');
      eq(res.status, 200, 'GET / status');
      ok((res.headers.get('content-type') ?? '').startsWith('text/html'), `GET / content-type; got ${short(res.headers.get('content-type'))}`);
      includes(res.text, '<div id="root">', 'index.html must contain <div id="root">');
      matches(res.text, /<html[^>]*lang="zh-CN"/i, 'index.html lang=zh-CN');
      includes(res.text, SITE_NAME, 'title contains SITE_NAME');
      matches(res.text, /<meta[^>]+name="viewport"/i, 'viewport meta');
      matches(res.text, /rel="icon"[^>]*href="\/favicon\.svg"|href="\/favicon\.svg"[^>]*rel="icon"/i, 'favicon link /favicon.svg');
      matches(res.text, /theme-color/i, 'theme-color meta');
      const refs = await (async () => {
        const scripts = [...res.text.matchAll(/<script[^>]+src="([^"]+)"/gi)].map((m) => m[1]);
        const links = [...res.text.matchAll(/<link[^>]+href="([^"]+)"/gi)].map((m) => m[1]);
        return [...scripts, ...links];
      })();
      ok(refs.some((r) => r.endsWith('.js') || r.endsWith('.tsx')), `index.html must reference a local JS module; refs=${short(refs)}`);
      for (const ref of refs) ok(!(ref.startsWith('http://') || ref.startsWith('https://') || ref.startsWith('//')), `external asset reference in index.html: ${ref}`);
    });

    await reporter.check('[static] JS/CSS/favicon assets load 200 same-origin; CSS has no external imports/urls', async () => {
      const indexRes = await call('/');
      const scripts = [...indexRes.text.matchAll(/<script[^>]+src="([^"]+)"/gi)].map((m) => m[1]);
      const links = [...indexRes.text.matchAll(/<link[^>]+href="([^"]+)"/gi)].map((m) => m[1]);
      const moduleRefs = scripts.filter((r) => r.startsWith('/') && r !== '/@vite/client');
      ok(moduleRefs.some((r) => r === '/src/web/main.tsx' || r.endsWith('.js')), `index.html references no local JS module; scripts=${short(scripts)}`);
      let jsCount = 0;
      for (const ref of moduleRefs) {
        const res = await call(ref);
        eq(res.status, 200, `GET ${ref} status`);
        const ct = (res.headers.get('content-type') ?? '').toLowerCase();
        jsCount += 1;
        ok(ct.includes('javascript'), `JS content-type for ${ref}; got ${short(ct)}`);
        ok(res.text.length > 1000, `${ref} suspiciously small`);
      }
      const cssRef = '/src/web/styles.css?direct';
      const cssRes = await call(cssRef);
      eq(cssRes.status, 200, `GET ${cssRef} status`);
      ok((cssRes.headers.get('content-type') ?? '').toLowerCase().includes('text/css'), `CSS content-type for ${cssRef}; got ${short(cssRes.headers.get('content-type'))}`);
      ok(!/@import/i.test(cssRes.text), `${cssRef} must not @import external CSS`);
      ok(!/url\(\s*['"]?https?:/i.test(cssRes.text), `${cssRef} must not reference external url(http...)`);
      const faviconLink = links.find((r) => r === '/favicon.svg');
      ok(faviconLink, `favicon link missing; links=${short(links)}`);
      const faviconRes = await call('/favicon.svg');
      eq(faviconRes.status, 200, 'GET /favicon.svg status');
      ok((faviconRes.headers.get('content-type') ?? '').toLowerCase().includes('image/svg+xml'), `favicon content-type; got ${short(faviconRes.headers.get('content-type'))}`);
      includes(faviconRes.text, '<svg', 'favicon.svg is an SVG');
      ok(jsCount >= 1, 'at least one JS asset loaded');
      return `${jsCount} js, 1 css, favicon`;
    });

    await reporter.check('[static] SPA fallback: /history (and /some/deep/route) -> 200 text/html index', async () => {
      for (const path of ['/history', '/some/deep/route?x=1']) {
        const res = await call(path);
        eq(res.status, 200, `GET ${path} status`);
        ok((res.headers.get('content-type') ?? '').startsWith('text/html'), `GET ${path} content-type; got ${short(res.headers.get('content-type'))}`);
        includes(res.text, '<div id="root">', `GET ${path} should be the SPA index`);
      }
    });

    const summary = reporter.summary();
    return summary.failed > 0 ? 1 : 0;
  } finally {
    await cleanup();
  }
}

const code = await main();
process.exitCode = code;
process.exit(code);
