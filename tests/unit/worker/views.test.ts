import { describe, expect, it } from 'vitest';
import {
  API_PREFIX,
  DISCLAIMER,
  SITE_NAME,
  UPSTREAM_REPO_URL,
  UPSTREAM_SITE_URL,
  apiDownloadLatestPath,
  apiDownloadVersionPath,
  apiLatestPath,
  apiVersionsPath,
} from '../../../src/shared/constants';
import type { OverviewResponse } from '../../../src/shared/api';
import type { StoredGithub } from '../../../src/shared/types';
import {
  UNOFFICIAL_DISCLAIMER_EN,
  buildChannelView,
  buildFeedsResponse,
  buildGithubReleaseViews,
  buildHealthResponse,
  buildLatestResponse,
  buildOverviewResponse,
  buildReleasesResponse,
  buildVersionsResponse,
  channelApiLinks,
  computeLagHours,
  hiddenBuilds,
  resolveLatestBuild,
  resolveOrigin,
  sortBuildsForOverview,
  toBuildView,
} from '../../../src/worker/views';
import { compareVersionsDesc } from '../../../src/worker/version';
import {
  FEED_VERSION,
  GITHUB_REPO,
  HIDDEN_VERSION,
  NOW_ISO,
  TRACKER_ORIGIN,
  appImageUrl,
  configFor,
  makeBuild,
  makeFeedView,
  makeRelease,
  makeState,
  must,
} from './helpers';

const ORIGIN = 'https://tracker.example';
const CHANNELS_ORIGIN = TRACKER_ORIGIN;

function verification(status: 'available' | 'missing' | 'error' | 'unknown', checked_at: string | null = NOW_ISO, last_modified: string | null = null) {
  return { status, http_status: status === 'available' ? 200 : status === 'missing' ? 404 : null, checked_at, last_modified, etag: null, error: status === 'error' ? 'boom' : null };
}

describe('resolveLatestBuild', () => {
  it('prefers a non-missing current build over a higher available build', () => {
    const state = makeState({
      builds: [
        makeBuild({ channel: 'nightly', version: '0.4.0', feed_state: 'current' }),
        makeBuild({ channel: 'nightly', version: '9.9.9', feed_state: 'never-referenced' }),
        makeBuild({ channel: 'develop', version: '0.4.0', feed_state: 'current' }),
      ],
    });
    expect(resolveLatestBuild(state, 'nightly')?.version).toBe('0.4.0');
    expect(resolveLatestBuild(state, 'develop')?.version).toBe('0.4.0');
  });

  it('falls back to the highest available build when the current one is missing', () => {
    const state = makeState({
      builds: [
        makeBuild({ channel: 'nightly', version: '0.4.0', feed_state: 'current', verification: verification('missing') }),
        makeBuild({ channel: 'nightly', version: '0.5.0', feed_state: 'never-referenced' }),
        makeBuild({ channel: 'nightly', version: '0.6.0', feed_state: 'stale', verification: verification('missing') }),
        makeBuild({ channel: 'nightly', version: '0.3.0', feed_state: 'never-referenced' }),
      ],
    });
    expect(resolveLatestBuild(state, 'nightly')?.version).toBe('0.5.0');
  });

  it('falls back to the highest non-missing (unknown/error) build when none is available', () => {
    const state = makeState({
      builds: [
        makeBuild({ channel: 'nightly', version: '0.4.0', feed_state: 'current', verification: verification('missing') }),
        makeBuild({ channel: 'nightly', version: '0.5.0', feed_state: 'never-referenced', verification: verification('unknown') }),
        makeBuild({ channel: 'nightly', version: '0.5.0-rc.1', feed_state: 'never-referenced', verification: verification('error') }),
        makeBuild({ channel: 'nightly', version: '0.9.0', feed_state: 'stale', verification: verification('missing') }),
      ],
    });
    expect(resolveLatestBuild(state, 'nightly')?.version).toBe('0.5.0');
  });

  it('returns null when every build is missing or the channel is empty', () => {
    const state = makeState({
      builds: [makeBuild({ channel: 'nightly', version: '0.4.0', verification: verification('missing') })],
    });
    expect(resolveLatestBuild(state, 'nightly')).toBeNull();
    expect(resolveLatestBuild(state, 'develop')).toBeNull();
  });

  it('tolerates unparsable versions with string-descending order', () => {
    expect(compareVersionsDesc('0.10.0', '0.3.0')).toBeLessThan(0);
    expect(compareVersionsDesc('0.3.0', '0.10.0')).toBeGreaterThan(0);
    expect(compareVersionsDesc('zeta', 'alpha')).toBeLessThan(0);
    expect(compareVersionsDesc('zeta', '1.0.0')).toBeLessThan(0);
    expect(compareVersionsDesc('1.0.0', '1.0.0')).toBe(0);
    const state = makeState({
      builds: [
        makeBuild({ channel: 'nightly', version: 'alpha', feed_state: 'never-referenced' }),
        makeBuild({ channel: 'nightly', version: 'zeta', feed_state: 'never-referenced' }),
        makeBuild({ channel: 'nightly', version: '1.0.0', feed_state: 'never-referenced' }),
      ],
    });
    expect(resolveLatestBuild(state, 'nightly')?.version).toBe('zeta');
  });
});

describe('toBuildView and mirrors', () => {
  it('builds absolute links, mirror entries and a github/verification view', () => {
    const link = {
      tag: 'dsh-v0.4.0-alpha.1',
      release_url: `https://github.com/${GITHUB_REPO}/releases/tag/dsh-v0.4.0-alpha.1`,
      published_at: '2026-12-23T13:50:08Z',
      prerelease: false,
      exact: true,
    };
    const nightly = makeBuild({ channel: 'nightly', version: FEED_VERSION, github: link, verification: { ...verification('available', NOW_ISO, '2026-12-23T13:24:42.000Z'), error: 'stale-error' } });
    const develop = makeBuild({ channel: 'develop', version: FEED_VERSION });
    const state = makeState({ builds: [nightly, develop] });
    const view = toBuildView(nightly, state, ORIGIN);
    expect(view.download_url).toBe(`${ORIGIN}${apiDownloadVersionPath('nightly', FEED_VERSION)}`);
    expect(view.url).toBe(appImageUrl(FEED_VERSION, 'nightly'));
    expect(view.mirrors).toEqual([
      {
        channel: 'develop',
        url: appImageUrl(FEED_VERSION, 'develop'),
        download_url: `${ORIGIN}${apiDownloadVersionPath('develop', FEED_VERSION)}`,
      },
    ]);
    expect(view.github).toEqual(link);
    expect(view.verification).toEqual({
      status: 'available',
      http_status: 200,
      checked_at: NOW_ISO,
      last_modified: '2026-12-23T13:24:42.000Z',
      etag: null,
    });
    expect(view.verification).not.toHaveProperty('error');
    expect(view.sources).not.toBe(nightly.sources);

    const developView = toBuildView(develop, state, ORIGIN);
    expect(developView.mirrors[0]?.channel).toBe('nightly');
    expect(developView.github).toBeNull();
  });

  it('has no mirrors when the other channel does not track the version', () => {
    const build = makeBuild({ channel: 'nightly', version: '0.1.0' });
    const view = toBuildView(build, makeState({ builds: [build] }), ORIGIN);
    expect(view.mirrors).toEqual([]);
  });

  it('encodes the version in download_url', () => {
    const build = makeBuild({ channel: 'nightly', version: '1.0.0+build.7' });
    const view = toBuildView(build, makeState({ builds: [build] }), ORIGIN);
    expect(view.download_url).toBe(`${ORIGIN}${API_PREFIX}/nightly/download/1.0.0%2Bbuild.7`);
  });
});

describe('versions and channel views', () => {
  it('sorts versions semver descending and exposes response fields', () => {
    const state = makeState({
      builds: [
        makeBuild({ channel: 'nightly', version: '0.3.0', feed_state: 'stale' }),
        makeBuild({ channel: 'nightly', version: '0.10.0', feed_state: 'stale' }),
        makeBuild({ channel: 'nightly', version: FEED_VERSION }),
        makeBuild({ channel: 'develop', version: FEED_VERSION }),
      ],
      feeds: { nightly: makeFeedView('nightly', { status: 'ok', version: FEED_VERSION }) },
      updated_at: '2026-12-24T12:00:00.000Z',
    });
    const response = buildVersionsResponse(state, 'nightly', ORIGIN);
    expect(response.channel).toBe('nightly');
    expect(response.versions.map((build) => build.version)).toEqual(['0.10.0', FEED_VERSION, '0.3.0']);
    expect(response.count).toBe(3);
    expect(response.latest).toBe(FEED_VERSION);
    expect(response.feed.status).toBe('ok');
    expect(response.feed.version).toBe(FEED_VERSION);
    expect(response.observed_at).toBe('2026-12-24T12:00:00.000Z');
  });

  it('falls back to string ordering for unparsable versions', () => {
    const state = makeState({
      builds: [
        makeBuild({ channel: 'nightly', version: '0.1.0', feed_state: 'stale' }),
        makeBuild({ channel: 'nightly', version: 'aaa', feed_state: 'never-referenced' }),
        makeBuild({ channel: 'nightly', version: 'zzz', feed_state: 'never-referenced' }),
      ],
    });
    const response = buildVersionsResponse(state, 'nightly', ORIGIN);
    expect(response.versions.map((build) => build.version)).toEqual(['zzz', 'aaa', '0.1.0']);
  });

  it('exposes latest json + channel api links built from the request origin', () => {
    const state = makeState({
      builds: [makeBuild({ channel: 'develop', version: FEED_VERSION })],
      updated_at: '2026-12-24T12:00:00.000Z',
    });
    const view = buildChannelView(state, 'develop', ORIGIN);
    expect(view.channel).toBe('develop');
    expect(view.latest?.version).toBe(FEED_VERSION);
    expect(view.count).toBe(1);
    expect(view.api).toEqual({
      latest: `${ORIGIN}${apiLatestPath('develop')}`,
      latest_json: `${ORIGIN}${apiLatestPath('develop')}?format=json`,
      download_latest: `${ORIGIN}${apiDownloadLatestPath('develop')}`,
      download_version: `${ORIGIN}${API_PREFIX}/develop/download/{version}`,
      versions: `${ORIGIN}${apiVersionsPath('develop')}`,
      channel: `${ORIGIN}${API_PREFIX}/develop`,
    });
    const latest = buildLatestResponse(state, 'develop', ORIGIN);
    expect(latest).not.toBeNull();
    const payload = must(latest);
    expect(payload.observed_at).toBe('2026-12-24T12:00:00.000Z');
    expect(payload.api).toEqual({
      latest: `${ORIGIN}${apiLatestPath('develop')}`,
      download: `${ORIGIN}${apiDownloadLatestPath('develop')}`,
      versions: `${ORIGIN}${apiVersionsPath('develop')}`,
    });
    expect(buildLatestResponse(makeState(), 'develop', ORIGIN)).toBeNull();
    expect(channelApiLinks('nightly', ORIGIN).channel).toBe(`${ORIGIN}${API_PREFIX}/nightly`);
  });
});

describe('hidden builds, overview and stats', () => {
  const github: StoredGithub = {
    fetched_at: '2026-12-24T12:00:00.000Z',
    repo: GITHUB_REPO,
    releases: [
      makeRelease({ version: FEED_VERSION, published_at: '2026-12-23T13:50:08Z' }),
      makeRelease({ version: '0.3.0-rc.4', published_at: '2026-12-18T10:00:00Z', prerelease: true }),
      makeRelease({ version: '0.3.0-rc.5', published_at: '2026-12-22T10:00:00Z', prerelease: true }),
    ],
  };

  function overviewState() {
    return makeState({
      feeds: {
        nightly: makeFeedView('nightly', { status: 'ok', http_status: 200, version: FEED_VERSION }),
        develop: makeFeedView('develop', { status: 'ok', http_status: 200, version: FEED_VERSION }),
        stable: makeFeedView('stable', { status: 'missing', http_status: 404, error: 'HTTP 404' }),
      },
      builds: [
        makeBuild({ channel: 'nightly', version: FEED_VERSION, feed_state: 'current' }),
        makeBuild({ channel: 'develop', version: FEED_VERSION, feed_state: 'current' }),
        makeBuild({ channel: 'nightly', version: HIDDEN_VERSION, feed_state: 'never-referenced', sources: ['seed', 'github-issue'], verification: verification('available', NOW_ISO, '2026-12-19T10:00:00.000Z') }),
        makeBuild({ channel: 'develop', version: HIDDEN_VERSION, feed_state: 'never-referenced', sources: ['seed'], verification: verification('available', NOW_ISO, '2026-12-19T10:30:00.000Z') }),
        makeBuild({ channel: 'nightly', version: '0.2.0', feed_state: 'stale' }),
        makeBuild({ channel: 'nightly', version: '0.1.0', feed_state: 'never-referenced', verification: verification('missing') }),
        makeBuild({ channel: 'nightly', version: '0.0.5', feed_state: 'never-referenced', verification: verification('error') }),
      ],
      github,
      updated_at: '2026-12-24T12:00:00.000Z',
    });
  }

  it('filters hidden builds to never-referenced + available, sorted semver desc then channel', () => {
    const state = overviewState();
    const hidden = hiddenBuilds(state);
    expect(hidden.map((build) => `${build.channel}@${build.version}`)).toEqual([
      `nightly@${HIDDEN_VERSION}`,
      `develop@${HIDDEN_VERSION}`,
    ]);
    const stale = makeBuild({ channel: 'nightly', version: '9.0.0', feed_state: 'stale' });
    const missing = makeBuild({ channel: 'nightly', version: '9.0.0', feed_state: 'never-referenced', verification: verification('missing') });
    expect(hiddenBuilds(makeState({ builds: [stale, missing] }))).toEqual([]);
  });

  it('sorts overview builds channel (nightly, develop) then semver desc', () => {
    const state = overviewState();
    const sorted = sortBuildsForOverview(state.builds);
    expect(sorted.map((build) => `${build.channel}@${build.version}`)).toEqual([
      `nightly@${FEED_VERSION}`,
      `nightly@${HIDDEN_VERSION}`,
      'nightly@0.2.0',
      'nightly@0.1.0',
      'nightly@0.0.5',
      `develop@${FEED_VERSION}`,
      `develop@${HIDDEN_VERSION}`,
    ]);
  });

  it('builds the full overview response per contract', () => {
    const state = overviewState();
    const cfg = configFor({ SITE_ORIGIN: `${ORIGIN}/` });
    const origin = resolveOrigin(cfg, 'https://request-origin.example/some/path');
    expect(origin).toBe(ORIGIN);
    const overview = buildOverviewResponse(state, 'kv', cfg, NOW_ISO, origin);
    expect(overview.site).toEqual({
      name: SITE_NAME,
      unofficial: true,
      disclaimer: DISCLAIMER,
      disclaimer_en: UNOFFICIAL_DISCLAIMER_EN,
      upstream_site: UPSTREAM_SITE_URL,
      upstream_repo: UPSTREAM_REPO_URL,
    });
    expect(overview.generated_at).toBe(NOW_ISO);
    expect(overview.state_updated_at).toBe('2026-12-24T12:00:00.000Z');
    expect(Object.keys(overview.channels)).toEqual(['nightly', 'develop']);
    expect(overview.channels.nightly.latest?.version).toBe(FEED_VERSION);
    expect(Object.keys(overview.feeds)).toEqual(['nightly', 'develop', 'stable']);
    expect(overview.feeds.stable.status).toBe('missing');
    expect(overview.builds).toHaveLength(7);
    expect(overview.hidden_builds.map((build) => build.version)).toEqual([HIDDEN_VERSION, HIDDEN_VERSION]);
    expect(overview.github?.repo).toBe(GITHUB_REPO);
    expect(overview.github?.fetched_at).toBe(github.fetched_at);
    expect(overview.stats).toEqual({
      total_builds: 7,
      hidden_builds: 2,
      releases: 3,
      releases_with_linux_appimage: 2,
      latest_nightly: FEED_VERSION,
      latest_develop: FEED_VERSION,
      hidden_versions: [HIDDEN_VERSION],
      stored_source: 'kv',
    });
    expect(overview.sync).toBeNull();
    expect(overview.api).toEqual({
      base: `${ORIGIN}${API_PREFIX}`,
      overview: `${ORIGIN}${API_PREFIX}/overview`,
      latest: `${ORIGIN}${API_PREFIX}/{channel}/latest`,
      download_latest: `${ORIGIN}${API_PREFIX}/{channel}/download/latest`,
      download_version: `${ORIGIN}${API_PREFIX}/{channel}/download/{version}`,
      versions: `${ORIGIN}${API_PREFIX}/{channel}/versions`,
      github: `${ORIGIN}${API_PREFIX}/github`,
      health: `${ORIGIN}/v1/health`,
    });
    const typed: OverviewResponse = overview;
    expect(typed.stats.stored_source).toBe('kv');
    expect(overview.channels.nightly.api.latest).toBe(`${ORIGIN}${apiLatestPath('nightly')}`);
    expect(overview.channels.develop.versions.map((build) => build.version)).toEqual([FEED_VERSION, HIDDEN_VERSION]);
    expect(overview.hidden_builds[0]?.mirrors[0]?.channel).toBe('develop');
  });

  it('honors stored_source memory', () => {
    const overview = buildOverviewResponse(overviewState(), 'memory', configFor(), NOW_ISO, ORIGIN);
    expect(overview.stats.stored_source).toBe('memory');
  });
});

describe('GitHub release analysis', () => {
  it('links exact and dated builds, computes feed_referenced and lag_hours', () => {
    const releases = [
      makeRelease({ version: FEED_VERSION, published_at: '2026-12-23T13:50:08Z' }),
      makeRelease({ version: '0.3.0-rc.4', published_at: '2026-12-18T10:00:00Z', prerelease: true, assets_count: 0 }),
      makeRelease({ version: '0.3.0-rc.5', published_at: '2026-12-22T10:00:00Z', prerelease: true }),
    ];
    const state = makeState({
      builds: [
        makeBuild({ channel: 'nightly', version: FEED_VERSION, feed_state: 'current', verification: verification('available', NOW_ISO, '2026-12-23T13:24:42.988Z') }),
        makeBuild({ channel: 'develop', version: FEED_VERSION, feed_state: 'current', verification: verification('available', NOW_ISO, '2026-12-23T14:00:00.000Z') }),
        makeBuild({ channel: 'nightly', version: HIDDEN_VERSION, feed_state: 'never-referenced', sources: ['seed'], verification: verification('available', NOW_ISO, '2026-12-19T10:00:00.000Z') }),
        makeBuild({ channel: 'develop', version: HIDDEN_VERSION, feed_state: 'never-referenced', sources: ['seed'], verification: verification('available', NOW_ISO, '2026-12-19T10:30:00.000Z') }),
      ],
      github: { fetched_at: '2026-12-24T12:00:00.000Z', repo: GITHUB_REPO, releases },
    });
    const views = buildGithubReleaseViews(state, ORIGIN);
    expect(views).toHaveLength(3);

    const alpha = must(views[0]);
    expect(alpha.tag).toBe(`dsh-v${FEED_VERSION}`);
    expect(alpha.version).toBe(FEED_VERSION);
    expect(alpha.name).toBe(`dsh-v${FEED_VERSION}`);
    expect(alpha.html_url).toContain(`/releases/tag/dsh-v${FEED_VERSION}`);
    expect(alpha.assets_count).toBe(0);
    expect(alpha.linux_appimage).toBe(true);
    expect(alpha.feed_referenced).toBe(true);
    expect(alpha.dated_builds).toEqual([]);
    expect(alpha.cdn_builds.map((build) => build.channel)).toEqual(['nightly', 'develop']);
    expect(alpha.cdn_builds[0]).toEqual({
      channel: 'nightly',
      version: FEED_VERSION,
      feed_state: 'current',
      status: 'available',
      url: appImageUrl(FEED_VERSION, 'nightly'),
      download_url: `${ORIGIN}${apiDownloadVersionPath('nightly', FEED_VERSION)}`,
      size: 411320769,
      last_modified: '2026-12-23T13:24:42.988Z',
    });
    expect(alpha.lag_hours).toBe(-0.42);

    const rc4 = must(views[1]);
    expect(rc4.prerelease).toBe(true);
    expect(rc4.linux_appimage).toBe(true);
    expect(rc4.feed_referenced).toBe(false);
    expect(rc4.dated_builds).toEqual([HIDDEN_VERSION]);
    expect(rc4.cdn_builds.map((build) => `${build.channel}@${build.version}`)).toEqual([
      `nightly@${HIDDEN_VERSION}`,
      `develop@${HIDDEN_VERSION}`,
    ]);
    expect(rc4.cdn_builds[0]?.feed_state).toBe('never-referenced');
    expect(rc4.cdn_builds[0]?.download_url).toBe(`${ORIGIN}${apiDownloadVersionPath('nightly', HIDDEN_VERSION)}`);
    expect(rc4.lag_hours).toBe(computeLagHours('2026-12-18T10:00:00Z', ['2026-12-19T10:00:00.000Z', '2026-12-19T10:30:00.000Z']));

    const rc5 = must(views[2]);
    expect(rc5.linux_appimage).toBe(false);
    expect(rc5.feed_referenced).toBe(false);
    expect(rc5.cdn_builds).toEqual([]);
    expect(rc5.dated_builds).toEqual([]);
    expect(rc5.lag_hours).toBeNull();
  });

  it('computes lag_hours from the earliest Last-Modified, rounded to 2 decimals', () => {
    expect(computeLagHours('2026-12-24T00:00:00Z', ['2026-12-24T06:24:00Z', '2026-12-24T07:00:00Z'])).toBe(6.4);
    expect(computeLagHours('2026-12-24T00:00:00Z', ['2026-12-24T07:00:00Z', '2026-12-24T05:00:00Z'])).toBe(5);
    expect(computeLagHours('2026-12-24T00:00:00Z', [null, 'not-a-date'])).toBeNull();
    expect(computeLagHours(null, ['2026-12-24T06:00:00Z'])).toBeNull();
    expect(computeLagHours('2026-12-23T13:50:08Z', ['2026-12-23T13:24:42.988Z'])).toBe(-0.42);
  });

  it('returns a null github payload when no github state exists', () => {
    const state = makeState();
    const releases = buildReleasesResponse(state, configFor({ GITHUB_REPO: 'custom/repo' }), ORIGIN);
    expect(releases).toEqual({ fetched_at: null, repo: 'custom/repo', releases: [] });
    const overview = buildOverviewResponse(state, 'memory', configFor(), NOW_ISO, ORIGIN);
    expect(overview.github).toBeNull();
    expect(overview.stats.releases).toBe(0);
    expect(overview.stats.releases_with_linux_appimage).toBe(0);
    expect(overview.stats.latest_nightly).toBeNull();
    expect(overview.stats.latest_develop).toBeNull();
  });
});

describe('feeds, health and origin helpers', () => {
  it('returns all three feeds with the state observed_at', () => {
    const state = makeState({
      updated_at: '2026-12-24T12:00:00.000Z',
      feeds: {
        nightly: makeFeedView('nightly', { status: 'ok', version: FEED_VERSION, http_status: 200 }),
        stable: makeFeedView('stable', { status: 'missing', http_status: 404 }),
      },
    });
    const response = buildFeedsResponse(state);
    expect(response.observed_at).toBe('2026-12-24T12:00:00.000Z');
    expect(Object.keys(response.feeds)).toEqual(['nightly', 'develop', 'stable']);
    expect(response.feeds.nightly.version).toBe(FEED_VERSION);
    expect(response.feeds.stable.status).toBe('missing');
    expect(response.feeds.develop.channel).toBe('develop');
  });

  it('builds health fields from the resolved latest versions', () => {
    const state = makeState({
      builds: [
        makeBuild({ channel: 'nightly', version: FEED_VERSION }),
        makeBuild({ channel: 'develop', version: '9.9.9' }),
      ],
      updated_at: '2026-12-24T12:00:00.000Z',
    });
    expect(buildHealthResponse(state, NOW_ISO)).toEqual({
      status: 'ok',
      service: 'dsh-desktop-linux-tracker',
      version: '1',
      now: NOW_ISO,
      state_updated_at: '2026-12-24T12:00:00.000Z',
      channels: { nightly: FEED_VERSION, develop: '9.9.9' },
    });
    expect(buildHealthResponse(null, NOW_ISO)).toMatchObject({
      state_updated_at: null,
      channels: { nightly: null, develop: null },
    });
  });

  it('resolves origin from SITE_ORIGIN, else the request URL origin', () => {
    expect(resolveOrigin(configFor({ SITE_ORIGIN: 'https://site.example/' }), 'https://request.example/v1/x')).toBe('https://site.example');
    expect(resolveOrigin(configFor(), 'https://request.example/v1/x')).toBe('https://request.example');
    expect(resolveOrigin(configFor({ SITE_ORIGIN: 'not a url' }), 'https://request.example/v1/x')).toBe('https://request.example');
    expect(CHANNELS_ORIGIN).toBe('https://tracker.example');
  });
});
