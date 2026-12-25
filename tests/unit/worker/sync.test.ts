import { beforeEach, describe, expect, it } from 'vitest';
import { API_PREFIX, MAX_SYNC_HISTORY } from '../../../src/shared/constants';
import type { OverviewResponse } from '../../../src/shared/api';
import type { StoredBuild, SyncReport, TrackerState } from '../../../src/shared/types';
import type { WorkerDeps } from '../../../src/worker/env';
import worker, {
  handleRequest,
  handleScheduled,
  resetWorkerRuntimeForTests,
  syncTracker,
} from '../../../src/worker/index';
import {
  CDN_BASE,
  FEED_VERSION,
  GITHUB_ORIGIN,
  GITHUB_REPO,
  HIDDEN_VERSION,
  NOW,
  NOW_ISO,
  TRACKER_ORIGIN,
  appImageUrl,
  apiPath,
  baseEnv,
  buildFeedYaml,
  createCtx,
  createMockFetch,
  createUpstreamMock,
  makeBuild,
  makeRelease,
  makeRequest,
  makeState,
  must,
  readJson,
  type MemoryKv,
  MemoryKv as MemoryKvClass,
} from './helpers';

beforeEach(() => {
  resetWorkerRuntimeForTests();
});

const ALPHA = FEED_VERSION;
const NOW2 = new Date('2026-12-25T01:00:00.000Z');
const NOW2_ISO = NOW2.toISOString();

function savedState(kv: MemoryKv): TrackerState {
  return JSON.parse(must(kv.store.get('state'), 'kv state')) as TrackerState;
}

function hiddens(state: TrackerState): StoredBuild[] {
  return state.builds.filter((build) => build.version === HIDDEN_VERSION);
}

function buildOf(state: TrackerState, channel: 'nightly' | 'develop', version: string): StoredBuild {
  return must(
    state.builds.find((build) => build.channel === channel && build.version === version),
    `${channel}@${version}`,
  );
}

function urlsFor(upstream: ReturnType<typeof createUpstreamMock>, method: string, matches: (url: string) => boolean): string[] {
  return upstream.urls(method).filter(matches);
}

describe('syncTracker first sync', () => {
  it('collects feeds, verifies latest builds, links GitHub and runs the probe queue', async () => {
    const kv = new MemoryKvClass();
    const env = baseEnv(kv);
    const ctx = createCtx();
    const upstream = createUpstreamMock();
    const deps: WorkerDeps = { now: () => NOW, fetch: upstream.fetch };
    const report = await syncTracker(env, ctx.ctx, 'scheduled', NOW, deps);

    expect(report.trigger).toBe('scheduled');
    expect(report.started_at).toBe(NOW_ISO);
    expect(Number.isFinite(Date.parse(report.finished_at))).toBe(true);
    expect(report.feeds).toEqual([
      { channel: 'nightly', status: 'ok', version: ALPHA },
      { channel: 'develop', status: 'ok', version: ALPHA },
      { channel: 'stable', status: 'missing', version: null },
    ]);
    expect(report.github).toEqual({ ok: true, releases: 6, error: null });
    expect(report.probes).toEqual({ attempted: 20, found: 1, budget: 20 });
    expect(report.new_versions).toEqual([ALPHA, HIDDEN_VERSION]);
    expect(report.missing_versions).toEqual([]);
    expect(report.errors).toEqual([]);
    expect(upstream.calls.length).toBeLessThanOrEqual(45);
    expect(upstream.calls.length).toBe(28);
    expect(upstream.countByMethod('HEAD')).toBe(22);

    const state = savedState(kv);
    expect(state.schema_version).toBe(1);
    expect(state.updated_at).toBe(NOW_ISO);
    expect(state.created_at).toBe(NOW_ISO);
    expect(state.last_sync).toEqual(report);
    expect(state.sync_history).toEqual([report]);
    expect(state.github?.repo).toBe(GITHUB_REPO);
    expect(state.github?.fetched_at).toBe(NOW_ISO);
    expect(state.github?.releases).toHaveLength(6);
    expect(typeof state.github?.etag).toBe('string');
    expect(state.feed_cache?.nightly).toEqual({ raw: buildFeedYaml({ channel: 'nightly' }), path: null, sha512_top: null });
    expect(state.feed_cache?.develop).toEqual({ raw: buildFeedYaml({ channel: 'develop' }), path: null, sha512_top: null });
    expect(state.feed_cache?.stable).toBeUndefined();

    expect(state.feeds.nightly).toMatchObject({
      channel: 'nightly',
      url: `${CDN_BASE}/feeds/linux-x64/nightly-linux.yml`,
      status: 'ok',
      http_status: 200,
      version: ALPHA,
      release_date: '2026-12-23T13:24:42.988Z',
      staging_percentage: 100,
      fetched_at: NOW_ISO,
      last_modified: 'Wed, 23 Dec 2026 13:24:42 GMT',
      etag: '"feed-etag"',
      error: null,
    });
    expect(state.feeds.nightly.files).toEqual([
      { url: appImageUrl(ALPHA, 'nightly'), sha512: 'file-sha512', size: 411320769 },
    ]);
    expect(state.feeds.stable).toMatchObject({ status: 'missing', http_status: 404, version: null, error: 'HTTP 404' });
    expect(state.builds).toHaveLength(3);

    const alphaNightly = buildOf(state, 'nightly', ALPHA);
    expect(alphaNightly).toMatchObject({
      filename: `deepseek-harness-${ALPHA}-linux-x86_64.AppImage`,
      url: appImageUrl(ALPHA, 'nightly'),
      size: 411320769,
      sha512: 'file-sha512',
      release_date: '2026-12-23T13:24:42.988Z',
      staging_percentage: 100,
      feed_state: 'current',
      sources: ['feed', 'github-tag'],
      first_seen_at: NOW_ISO,
      last_seen_at: NOW_ISO,
      feed_seen_at: NOW_ISO,
    });
    expect(alphaNightly.verification).toMatchObject({
      status: 'available',
      http_status: 200,
      checked_at: NOW_ISO,
      last_modified: '2026-12-23T13:24:42.000Z',
      etag: '"appimage-etag"',
    });
    expect(alphaNightly.github).toMatchObject({
      tag: `dsh-v${ALPHA}`,
      release_url: `https://github.com/${GITHUB_REPO}/releases/tag/dsh-v${ALPHA}`,
      published_at: '2026-12-23T13:50:08Z',
      prerelease: false,
      exact: true,
    });
    const alphaDevelop = buildOf(state, 'develop', ALPHA);
    expect(alphaDevelop.url).toBe(appImageUrl(ALPHA, 'develop'));
    expect(alphaDevelop.github?.exact).toBe(true);
    expect(alphaDevelop.verification.status).toBe('available');

    const hidden = hiddens(state);
    expect(hidden).toHaveLength(1);
    const hiddenBuild = must(hidden[0]);
    expect(hiddenBuild).toMatchObject({
      channel: 'nightly',
      version: HIDDEN_VERSION,
      url: appImageUrl(HIDDEN_VERSION, 'nightly'),
      feed_state: 'never-referenced',
      sources: ['seed', 'github-tag', 'github-issue'],
      size: 411320769,
      sha512: null,
      release_date: null,
      staging_percentage: null,
      first_seen_at: NOW_ISO,
      last_seen_at: NOW_ISO,
      feed_seen_at: null,
    });
    expect(hiddenBuild.verification).toMatchObject({
      status: 'available',
      http_status: 200,
      checked_at: NOW_ISO,
      last_modified: '2026-12-23T13:24:42.000Z',
      etag: '"appimage-etag"',
    });
    expect(hiddenBuild.github).toMatchObject({
      tag: `dsh-v${HIDDEN_VERSION}`,
      exact: true,
      published_at: '2026-12-19T10:00:00Z',
      prerelease: true,
    });

    const cacheKeys = Object.keys(state.probe_cache);
    expect(cacheKeys).toHaveLength(19);
    expect(state.probe_cache[appImageUrl(HIDDEN_VERSION, 'nightly')]).toBeUndefined();
    expect(state.probe_cache[appImageUrl(HIDDEN_VERSION, 'develop')]).toEqual({ http_status: 404, at: NOW_ISO });
    expect(state.probe_cache[appImageUrl(`${ALPHA}.20261223.1`, 'nightly')]).toEqual({ http_status: 404, at: NOW_ISO });
    for (const entry of Object.values(state.probe_cache)) {
      expect(entry.at).toBe(NOW_ISO);
      expect(entry.http_status).toBe(404);
    }
    expect(urlsFor(upstream, 'HEAD', (url) => url === appImageUrl(HIDDEN_VERSION, 'develop'))).toHaveLength(1);
    expect(urlsFor(upstream, 'HEAD', (url) => url === appImageUrl(HIDDEN_VERSION, 'nightly'))).toHaveLength(1);
    expect(urlsFor(upstream, 'GET', (url) => url === `${GITHUB_ORIGIN}/repos/${GITHUB_REPO}/tags?per_page=100`)).toHaveLength(1);
    expect(
      upstream.calls.every((call) => call.method !== 'HEAD' || call.url.startsWith(`${CDN_BASE}/bin/linux-x64/`)),
    ).toBe(true);
  });

  it('exposes linked releases, dated builds and stats through the overview endpoint', async () => {
    const kv = new MemoryKvClass();
    const env = baseEnv(kv);
    const ctx = createCtx();
    const upstream = createUpstreamMock();
    const deps: WorkerDeps = { now: () => NOW, fetch: upstream.fetch };
    await syncTracker(env, ctx.ctx, 'request', NOW, deps);
    const callsAfterSync = upstream.calls.length;

    const overview = await readJson<OverviewResponse>(
      await handleRequest(makeRequest(API_PREFIX), env, ctx.ctx, { now: () => NOW, fetch: upstream.fetch }),
    );
    expect(upstream.calls.length).toBe(callsAfterSync);
    expect(overview.stats).toEqual({
      total_builds: 3,
      hidden_builds: 1,
      releases: 6,
      releases_with_linux_appimage: 3,
      latest_nightly: ALPHA,
      latest_develop: ALPHA,
      hidden_versions: [HIDDEN_VERSION],
      stored_source: 'kv',
    });
    expect(overview.sync).toEqual(must(savedState(kv).last_sync));
    const releases = must(overview.github).releases;
    expect(releases.map((release) => release.tag)).toEqual([
      `dsh-v${ALPHA}`,
      'dsh-v0.3.0-rc.5',
      `dsh-v${HIDDEN_VERSION}`,
      'dsh-v0.3.0-rc.4',
      'dsh-v0.3.0-rc.3',
      'dsh-v0.2.0-beta.1',
    ]);

    const alpha = must(releases[0]);
    expect(alpha.linux_appimage).toBe(true);
    expect(alpha.feed_referenced).toBe(true);
    expect(alpha.cdn_builds.map((build) => build.channel)).toEqual(['nightly', 'develop']);
    expect(alpha.cdn_builds.map((build) => build.version)).toEqual([ALPHA, ALPHA]);
    expect(alpha.lag_hours).toBe(-0.42);

    const rc5 = must(releases[1]);
    expect(rc5.linux_appimage).toBe(false);
    expect(rc5.feed_referenced).toBe(false);
    expect(rc5.cdn_builds).toEqual([]);
    expect(rc5.lag_hours).toBeNull();

    const hiddenRelease = must(releases[2]);
    expect(hiddenRelease.linux_appimage).toBe(true);
    expect(hiddenRelease.feed_referenced).toBe(false);
    expect(hiddenRelease.dated_builds).toEqual([]);
    expect(hiddenRelease.cdn_builds.map((build) => `${build.channel}@${build.version}`)).toEqual([
      `nightly@${HIDDEN_VERSION}`,
    ]);

    const rc4 = must(releases[3]);
    expect(rc4.linux_appimage).toBe(true);
    expect(rc4.feed_referenced).toBe(false);
    expect(rc4.dated_builds).toEqual([HIDDEN_VERSION]);
    expect(rc4.cdn_builds.map((build) => build.version)).toEqual([HIDDEN_VERSION]);
    expect(rc4.lag_hours).not.toBeNull();

    expect(must(releases[4]).linux_appimage).toBe(false);
    expect(must(releases[5]).linux_appimage).toBe(false);

    const alphaBuild = must(overview.channels.nightly.versions.find((build) => build.version === ALPHA));
    expect(alphaBuild.github).toMatchObject({ tag: `dsh-v${ALPHA}`, exact: true });
    expect(alphaBuild.download_url).toBe(`${TRACKER_ORIGIN}${API_PREFIX}/nightly/download/${ALPHA}`);
    expect(overview.hidden_builds[0]?.github).toMatchObject({ tag: `dsh-v${HIDDEN_VERSION}`, exact: true });
  });

  it('creates a never-referenced build from a dated probe candidate and links it as an extension', async () => {
    const kv = new MemoryKvClass();
    const env = baseEnv(kv);
    const ctx = createCtx();
    const datedVersion = `${ALPHA}.20261223.1`;
    const datedUrl = appImageUrl(datedVersion, 'nightly');
    const upstream = createUpstreamMock({
      includeDefaultAvailable: false,
      availableUrls: [appImageUrl(ALPHA, 'nightly'), appImageUrl(ALPHA, 'develop'), datedUrl],
    });
    const deps: WorkerDeps = { now: () => NOW, fetch: upstream.fetch };
    const report = await syncTracker(env, ctx.ctx, 'scheduled', NOW, deps);
    expect(report.probes).toEqual({ attempted: 20, found: 1, budget: 20 });
    expect(report.new_versions).toEqual([ALPHA, datedVersion]);
    expect(report.missing_versions).toEqual([]);
    expect(report.errors).toEqual([]);

    const state = savedState(kv);
    expect(state.builds).toHaveLength(3);
    const dated = buildOf(state, 'nightly', datedVersion);
    expect(dated).toMatchObject({
      feed_state: 'never-referenced',
      sources: ['probe'],
      url: datedUrl,
      size: 411320769,
      sha512: null,
      release_date: null,
      staging_percentage: null,
      first_seen_at: NOW_ISO,
      last_seen_at: NOW_ISO,
      feed_seen_at: null,
    });
    expect(dated.verification).toMatchObject({ status: 'available', http_status: 200, checked_at: NOW_ISO });
    expect(dated.github).toMatchObject({ tag: `dsh-v${ALPHA}`, exact: false });
    expect(state.probe_cache[datedUrl]).toBeUndefined();
    expect(state.probe_cache[appImageUrl(`${ALPHA}.20261223.1`, 'develop')]).toEqual({ http_status: 404, at: NOW_ISO });
    expect(urlsFor(upstream, 'HEAD', (url) => url === datedUrl)).toHaveLength(1);
  });
});

describe('syncTracker repeated and partial-failure runs', () => {
  it('updates last_seen/feed_seen_at on a same-version re-sync without new_versions', async () => {
    const kv = new MemoryKvClass();
    const env = baseEnv(kv);
    const ctx = createCtx();
    const upstream = createUpstreamMock();
    const deps: WorkerDeps = { now: () => NOW, fetch: upstream.fetch };
    const first = await syncTracker(env, ctx.ctx, 'scheduled', NOW, deps);
    expect(first.new_versions).toEqual([ALPHA, HIDDEN_VERSION]);
    const callsAfterFirst = upstream.calls.length;
    expect(callsAfterFirst).toBeLessThanOrEqual(45);
    const firstState = savedState(kv);
    const firstEtag = firstState.github?.etag;
    expect(typeof firstEtag).toBe('string');

    const secondDeps: WorkerDeps = { now: () => NOW2, fetch: upstream.fetch };
    const second = await syncTracker(env, ctx.ctx, 'scheduled', NOW2, secondDeps);
    expect(second.new_versions).toEqual([]);
    expect(second.missing_versions).toEqual([]);
    expect(second.errors).toEqual([]);
    expect(second.github).toEqual({ ok: true, releases: 6, error: null });
    expect(second.probes).toEqual({ attempted: 20, found: 0, budget: 20 });
    expect(upstream.calls.length - callsAfterFirst).toBeLessThanOrEqual(45);
    const releaseCalls = upstream.calls.filter((call) => call.url === `${GITHUB_ORIGIN}/repos/${GITHUB_REPO}/releases?per_page=100`);
    expect(releaseCalls).toHaveLength(2);
    expect(releaseCalls[0]?.headers['if-none-match']).toBeUndefined();
    expect(releaseCalls[1]?.headers['if-none-match']).toBe(firstEtag);

    const state = savedState(kv);
    expect(state.github?.etag).toBe(firstEtag);
    expect(state.github?.releases).toHaveLength(6);
    expect(state.github?.fetched_at).toBe(NOW2_ISO);
    expect(state.updated_at).toBe(NOW2_ISO);
    expect(state.sync_history).toHaveLength(2);
    expect(second.started_at).toBe(NOW2_ISO);
    const alpha = buildOf(state, 'nightly', ALPHA);
    expect(alpha.first_seen_at).toBe(NOW_ISO);
    expect(alpha.last_seen_at).toBe(NOW2_ISO);
    expect(alpha.feed_seen_at).toBe(NOW2_ISO);
    expect(alpha.feed_state).toBe('current');
    expect(alpha.github?.exact).toBe(true);
    const hidden = buildOf(state, 'nightly', HIDDEN_VERSION);
    expect(hidden.first_seen_at).toBe(NOW_ISO);
    expect(hidden.last_seen_at).toBe(NOW_ISO);
    expect(hidden.feed_seen_at).toBeNull();
    expect(hidden.feed_state).toBe('never-referenced');
    expect(hidden.verification.checked_at).toBe(NOW2_ISO);
    expect(hidden.verification.status).toBe('available');
    expect(state.builds).toHaveLength(3);
  });

  it('demotes the previous current build to stale when feeds move on', async () => {
    const kv = new MemoryKvClass();
    const env = baseEnv(kv);
    const ctx = createCtx();
    const upstream = createUpstreamMock();
    const firstDeps: WorkerDeps = { now: () => NOW, fetch: upstream.fetch };
    await syncTracker(env, ctx.ctx, 'scheduled', NOW, firstDeps);

    upstream.options.nightlyVersion = '0.5.0';
    upstream.options.developVersion = '0.5.0';
    const secondDeps: WorkerDeps = { now: () => NOW2, fetch: upstream.fetch };
    const second = await syncTracker(env, ctx.ctx, 'scheduled', NOW2, secondDeps);
    expect(second.feeds).toEqual([
      { channel: 'nightly', status: 'ok', version: '0.5.0' },
      { channel: 'develop', status: 'ok', version: '0.5.0' },
      { channel: 'stable', status: 'missing', version: null },
    ]);
    expect(second.new_versions).toEqual(['0.5.0']);
    expect(second.missing_versions).toEqual([ALPHA]);
    expect(second.probes).toEqual({ attempted: 20, found: 0, budget: 20 });
    expect(second.errors).toEqual([]);

    const state = savedState(kv);
    expect(state.builds).toHaveLength(5);
    const newNightly = buildOf(state, 'nightly', '0.5.0');
    expect(newNightly).toMatchObject({
      feed_state: 'current',
      sources: ['feed'],
      url: appImageUrl('0.5.0', 'nightly'),
      first_seen_at: NOW2_ISO,
      last_seen_at: NOW2_ISO,
      feed_seen_at: NOW2_ISO,
    });
    expect(newNightly.verification.status).toBe('available');
    expect(newNightly.verification.checked_at).toBe(NOW2_ISO);
    expect(newNightly.github).toBeNull();
    expect(buildOf(state, 'develop', '0.5.0').feed_state).toBe('current');

    for (const channel of ['nightly', 'develop'] as const) {
      const alpha = buildOf(state, channel, ALPHA);
      expect(alpha.feed_state).toBe('stale');
      expect(alpha.sources).toEqual(['feed', 'github-tag']);
      expect(alpha.first_seen_at).toBe(NOW_ISO);
      expect(alpha.last_seen_at).toBe(NOW_ISO);
      expect(alpha.feed_seen_at).toBe(NOW_ISO);
      expect(alpha.verification.status).toBe('missing');
      expect(alpha.verification.http_status).toBe(404);
      expect(alpha.verification.checked_at).toBe(NOW2_ISO);
      expect(alpha.github?.exact).toBe(true);
    }
    const hidden = buildOf(state, 'nightly', HIDDEN_VERSION);
    expect(hidden.feed_state).toBe('never-referenced');
    expect(hidden.verification.status).toBe('available');
    expect(hidden.verification.checked_at).toBe(NOW2_ISO);
    expect(state.sync_history).toHaveLength(2);
  });

  it('keeps previous state and old GitHub releases when feeds and GitHub fail', async () => {
    const oldGithub = {
      fetched_at: '2026-12-24T00:00:00.000Z',
      repo: GITHUB_REPO,
      releases: [makeRelease({ version: ALPHA, published_at: '2026-12-23T13:50:08Z' })],
    };
    const oldNightly = makeBuild({ channel: 'nightly', version: ALPHA, feed_state: 'current', first_seen_at: '2026-12-24T00:00:00.000Z', last_seen_at: '2026-12-24T00:00:00.000Z', feed_seen_at: '2026-12-24T00:00:00.000Z' });
    const oldDevelop = makeBuild({ channel: 'develop', version: ALPHA, feed_state: 'current', first_seen_at: '2026-12-24T00:00:00.000Z', last_seen_at: '2026-12-24T00:00:00.000Z', feed_seen_at: '2026-12-24T00:00:00.000Z' });
    const kv = new MemoryKvClass(makeState({ builds: [oldNightly, oldDevelop], github: oldGithub, updated_at: '2026-12-24T00:00:00.000Z' }));
    const env = baseEnv(kv);
    const ctx = createCtx();
    const upstream = createUpstreamMock({
      includeDefaultAvailable: false,
      availableUrls: [appImageUrl(ALPHA, 'nightly'), appImageUrl(ALPHA, 'develop')],
      nightlyFeedStatus: 500,
      githubStatus: 500,
      searchStatus: 500,
    });
    const deps: WorkerDeps = { now: () => NOW, fetch: upstream.fetch };
    const report = await syncTracker(env, ctx.ctx, 'scheduled', NOW, deps);

    expect(report.feeds).toEqual([
      { channel: 'nightly', status: 'error', version: null },
      { channel: 'develop', status: 'ok', version: ALPHA },
      { channel: 'stable', status: 'missing', version: null },
    ]);
    expect(report.github).toEqual({ ok: false, releases: 0, error: 'HTTP 500' });
    expect(report.errors).toEqual(['feed nightly: HTTP 500', 'github: HTTP 500', 'issue search: HTTP 500']);
    expect(report.new_versions).toEqual([]);
    expect(report.missing_versions).toEqual([]);
    expect(report.probes).toEqual({ attempted: 20, found: 0, budget: 20 });
    expect(report.started_at).toBe(NOW_ISO);

    const state = savedState(kv);
    expect(state.feeds.nightly).toMatchObject({ status: 'error', http_status: 500, version: null, error: 'HTTP 500' });
    expect(state.feeds.develop).toMatchObject({ status: 'ok', version: ALPHA, http_status: 200 });
    expect(state.github).toEqual(oldGithub);
    expect(state.builds).toHaveLength(2);
    const nightly = buildOf(state, 'nightly', ALPHA);
    expect(nightly.feed_state).toBe('current');
    expect(nightly.last_seen_at).toBe('2026-12-24T00:00:00.000Z');
    expect(nightly.github).toMatchObject({ tag: `dsh-v${ALPHA}`, exact: true });
    expect(nightly.verification.status).toBe('available');
    expect(nightly.verification.checked_at).toBe(NOW_ISO);
    const develop = buildOf(state, 'develop', ALPHA);
    expect(develop.last_seen_at).toBe(NOW_ISO);
    expect(develop.feed_seen_at).toBe(NOW_ISO);
    expect(state.updated_at).toBe(NOW_ISO);
    expect(state.last_sync).toEqual(report);
  });

  it('re-verifies at most four oldest builds, skips builds verified this sync and reports missing ones', async () => {
    const versions = ['0.1.0', '0.2.0', '0.3.0', '0.4.0', '0.5.0', '0.6.0'];
    const builds = versions.map((version) =>
      makeBuild({
        channel: 'nightly',
        version,
        feed_state: 'stale',
        verification: { status: 'available', http_status: 200, checked_at: null, last_modified: null, etag: null },
      }),
    );
    const kv = new MemoryKvClass(makeState({ builds, updated_at: '2026-12-24T00:00:00.000Z' }));
    const env = baseEnv(kv);
    const ctx = createCtx();
    const upstream = createUpstreamMock({
      allHeads404: true,
      releases: [],
      searchItems: [],
      nightlyFeedStatus: 404,
      developFeedStatus: 404,
    });
    const deps: WorkerDeps = { now: () => NOW, fetch: upstream.fetch };
    const report = await syncTracker(env, ctx.ctx, 'scheduled', NOW, deps);

    expect(report.feeds.map((feed) => feed.status)).toEqual(['missing', 'missing', 'missing']);
    expect(report.github).toEqual({ ok: true, releases: 0, error: null });
    expect(report.errors).toEqual([]);
    expect(report.probes).toEqual({ attempted: 2, found: 0, budget: 20 });
    expect(report.new_versions).toEqual([]);
    expect(report.missing_versions).toEqual(['0.6.0', '0.5.0', '0.4.0', '0.3.0', '0.2.0']);

    const state = savedState(kv);
    expect(state.builds).toHaveLength(6);
    for (const version of ['0.2.0', '0.3.0', '0.4.0', '0.5.0', '0.6.0']) {
      const build = buildOf(state, 'nightly', version);
      expect(build.verification).toMatchObject({ status: 'missing', http_status: 404, checked_at: NOW_ISO });
      expect(urlsFor(upstream, 'HEAD', (url) => url === appImageUrl(version, 'nightly'))).toHaveLength(1);
    }
    const untouched = buildOf(state, 'nightly', '0.1.0');
    expect(untouched.verification).toMatchObject({ status: 'available', http_status: 200, checked_at: null });
    expect(urlsFor(upstream, 'HEAD', (url) => url === appImageUrl('0.1.0', 'nightly'))).toHaveLength(0);
    expect(urlsFor(upstream, 'HEAD', (url) => url === appImageUrl(HIDDEN_VERSION, 'nightly'))).toHaveLength(1);
    expect(urlsFor(upstream, 'HEAD', (url) => url === appImageUrl(HIDDEN_VERSION, 'develop'))).toHaveLength(1);
    expect(upstream.countByMethod('HEAD')).toBe(7);
  });

  it('caps total subrequests at 45 with a large PROBE_BUDGET and caps effective probes', async () => {
    const kv = new MemoryKvClass();
    const env = baseEnv(kv, { PROBE_BUDGET: '100' });
    const ctx = createCtx();
    const upstream = createUpstreamMock();
    const deps: WorkerDeps = { now: () => NOW, fetch: upstream.fetch };
    const report = await syncTracker(env, ctx.ctx, 'scheduled', NOW, deps);
    expect(report.probes).toEqual({ attempted: 32, found: 1, budget: 100 });
    expect(report.errors).toEqual([]);
    expect(upstream.calls.length).toBeLessThanOrEqual(45);
    expect(upstream.calls.length).toBe(40);
    expect(report.new_versions).toEqual([ALPHA, HIDDEN_VERSION]);
  });

  it('keeps sync_history at MAX_SYNC_HISTORY entries', async () => {
    const oldHistory = Array.from({ length: MAX_SYNC_HISTORY }, (_, index) => ({ started_at: `old-${index}` })) as unknown as SyncReport[];
    const kv = new MemoryKvClass(makeState({ sync_history: oldHistory, updated_at: '2026-12-24T00:00:00.000Z' }));
    const env = baseEnv(kv);
    const ctx = createCtx();
    const upstream = createUpstreamMock();
    const deps: WorkerDeps = { now: () => NOW, fetch: upstream.fetch };
    const report = await syncTracker(env, ctx.ctx, 'scheduled', NOW, deps);
    const state = savedState(kv);
    expect(state.sync_history).toHaveLength(MAX_SYNC_HISTORY);
    expect(must(state.sync_history[0]).started_at).toBe('old-1');
    expect(state.sync_history[MAX_SYNC_HISTORY - 1]).toEqual(report);
    expect(state.last_sync).toEqual(report);
  });
});

describe('syncTracker dedupe, failures and entrypoints', () => {
  it('dedupes concurrent sync callers onto one in-flight promise', async () => {
    const kv = new MemoryKvClass();
    const env = baseEnv(kv);
    const ctx = createCtx();
    const upstream = createUpstreamMock();
    const deps: WorkerDeps = { now: () => NOW, fetch: upstream.fetch };
    const first = syncTracker(env, ctx.ctx, 'request', NOW, deps);
    const second = syncTracker(env, ctx.ctx, 'scheduled', NOW2, deps);
    expect(second).toBe(first);
    const [reportA, reportB] = await Promise.all([first, second]);
    expect(reportB).toBe(reportA);
    expect(reportA.trigger).toBe('request');
    expect(urlsFor(upstream, 'GET', (url) => url.endsWith('/feeds/linux-x64/nightly-linux.yml'))).toHaveLength(1);
    expect(savedState(kv).sync_history).toHaveLength(1);
  });

  it('never rejects when every upstream request throws; seeds become cached 404/errors', async () => {
    const kv = new MemoryKvClass();
    const env = baseEnv(kv);
    const ctx = createCtx();
    const failing = createMockFetch(() => {
      throw new Error('upstream down');
    });
    const report = await syncTracker(env, ctx.ctx, 'manual', NOW, { now: () => NOW, fetch: failing.fetch });
    expect(report.trigger).toBe('manual');
    expect(report.feeds).toEqual([
      { channel: 'nightly', status: 'error', version: null },
      { channel: 'develop', status: 'error', version: null },
      { channel: 'stable', status: 'error', version: null },
    ]);
    expect(report.github).toEqual({ ok: false, releases: 0, error: 'upstream down' });
    expect(report.probes).toEqual({ attempted: 2, found: 0, budget: 20 });
    expect(report.new_versions).toEqual([]);
    expect(report.missing_versions).toEqual([]);
    expect(report.errors).toEqual([
      'feed nightly: upstream down',
      'feed develop: upstream down',
      'feed stable: upstream down',
      'github: upstream down',
      'issue search: upstream down',
    ]);
    const state = savedState(kv);
    expect(state.builds).toEqual([]);
    expect(state.github).toBeNull();
    expect(state.last_sync).toEqual(report);
    expect(state.feeds.nightly.status).toBe('error');
    expect(Object.keys(state.probe_cache)).toHaveLength(2);
    for (const entry of Object.values(state.probe_cache)) {
      expect(entry).toEqual({ http_status: null, at: NOW_ISO });
    }
  });

  it('runs scheduled syncs via waitUntil and serves the saved state afterwards', async () => {
    expect(typeof worker.fetch).toBe('function');
    expect(typeof worker.scheduled).toBe('function');

    const kv = new MemoryKvClass();
    const env = baseEnv(kv);
    const ctx = createCtx();
    const upstream = createUpstreamMock();
    const deps: WorkerDeps = { now: () => NOW, fetch: upstream.fetch };
    await expect(handleScheduled(env, ctx.ctx, deps)).resolves.toBeUndefined();
    expect(ctx.pending).toHaveLength(1);
    await ctx.settle();
    expect(ctx.pending).toHaveLength(0);
    const saved = savedState(kv);
    expect(saved.last_sync?.trigger).toBe('scheduled');
    expect(saved.sync_history).toHaveLength(1);
    expect(saved.updated_at).toBe(NOW_ISO);

    const latest = await handleRequest(makeRequest(apiPath('/nightly/latest')), env, ctx.ctx, deps);
    expect(await latest.text()).toBe(`${ALPHA}\n`);
    expect(ctx.pending).toHaveLength(0);
    const overview = await readJson<OverviewResponse>(await handleRequest(makeRequest(API_PREFIX), env, ctx.ctx, deps));
    expect(overview.stats.stored_source).toBe('kv');
    expect(overview.sync?.trigger).toBe('scheduled');
    expect(overview.stats.total_builds).toBe(3);
  });

  it('scheduled handler resolves even when every upstream call fails', async () => {
    const env = baseEnv();
    const ctx = createCtx();
    const failing = createMockFetch(() => {
      throw new Error('offline');
    });
    await expect(handleScheduled(env, ctx.ctx, { now: () => NOW, fetch: failing.fetch })).resolves.toBeUndefined();
    await ctx.settle();
    const overview = await readJson<OverviewResponse>(
      await handleRequest(makeRequest(API_PREFIX), env, ctx.ctx, { now: () => NOW, fetch: failing.fetch }),
    );
    expect(overview.stats.total_builds).toBe(0);
    expect(overview.stats.stored_source).toBe('memory');
    expect(overview.sync?.trigger).toBe('scheduled');
    expect(overview.sync?.feeds.map((feed) => feed.status)).toEqual(['error', 'error', 'error']);
    expect(overview.sync?.github.ok).toBe(false);
    expect(overview.sync?.errors).toHaveLength(5);
    expect(overview.github).toBeNull();
    expect(overview.channels.nightly.latest).toBeNull();
    expect(overview.hidden_builds).toEqual([]);
  });
});
