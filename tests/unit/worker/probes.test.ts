import { describe, expect, it } from 'vitest';
import {
  generateProbeCandidates,
  headBuild,
  pickReverifyTargets,
  pruneProbeCache,
  reverifyBuilds,
  runProbes,
  type ProbeCandidate,
} from '../../../src/worker/probes';
import type { ProbeCacheEntry, StoredGithubRelease } from '../../../src/shared/types';
import {
  FEED_VERSION,
  HIDDEN_VERSION,
  NOW_ISO,
  appImageUrl,
  configFor,
  createMockFetch,
  headOnly,
  makeBuild,
  makeRelease,
  makeState,
  must,
} from './helpers';

const CUSTOM_BASE = 'http://127.0.0.1:5555/dsh-desk';

function indexOf(candidates: ProbeCandidate[], url: string): number {
  return candidates.findIndex((candidate) => candidate.url === url);
}

function buildWithVerification(channel: 'nightly' | 'develop', version: string, checked_at: string | null) {
  return makeBuild({ channel, version, verification: { status: 'available', http_status: 200, checked_at, last_modified: null, etag: null } });
}

describe('generateProbeCandidates', () => {
  it('orders seed -> exact tags -> issue links -> dated candidates and rebuilds URLs from CDN_BASE_URL', () => {
    const cfg = configFor({ CDN_BASE_URL: CUSTOM_BASE });
    const releases: StoredGithubRelease[] = [
      makeRelease({ version: FEED_VERSION, published_at: '2026-12-23T13:50:08Z' }),
      makeRelease({ version: '0.3.0-rc.5', published_at: '2026-12-22T10:00:00Z' }),
      makeRelease({ version: HIDDEN_VERSION, published_at: '2026-12-19T10:00:00Z' }),
      makeRelease({ version: '0.2.0-beta.1', published_at: '2026-12-10T10:00:00Z' }),
    ];
    const candidates = generateProbeCandidates(cfg, releases, [
      { channel: 'nightly', version: HIDDEN_VERSION },
      { channel: 'develop', version: FEED_VERSION },
    ]);

    expect(candidates.every((candidate) => candidate.url.startsWith(`${CUSTOM_BASE}/bin/linux-x64/`))).toBe(true);
    expect(candidates.some((candidate) => candidate.url.includes('download.deepseek.com'))).toBe(false);

    expect(candidates[0]?.url).toBe(appImageUrl(HIDDEN_VERSION, 'nightly', CUSTOM_BASE));
    expect(candidates[0]?.sources).toEqual(['seed', 'github-tag', 'github-issue']);
    expect(candidates[1]?.url).toBe(appImageUrl(HIDDEN_VERSION, 'develop', CUSTOM_BASE));
    expect(candidates[1]?.sources).toEqual(['seed', 'github-tag']);
    expect(candidates[2]?.url).toBe(appImageUrl(FEED_VERSION, 'nightly', CUSTOM_BASE));
    expect(candidates[2]?.sources).toEqual(['github-tag']);
    expect(candidates[3]?.url).toBe(appImageUrl(FEED_VERSION, 'develop', CUSTOM_BASE));
    expect(candidates[3]?.sources).toEqual(['github-tag', 'github-issue']);

    expect(candidates[4]?.url).toBe(appImageUrl('0.3.0-rc.5', 'nightly', CUSTOM_BASE));
    expect(candidates[4]?.sources).toEqual(['github-tag']);
    expect(candidates[5]?.url).toBe(appImageUrl('0.3.0-rc.5', 'develop', CUSTOM_BASE));

    const firstDated = appImageUrl(`${FEED_VERSION}.20261223.1`, 'nightly', CUSTOM_BASE);
    expect(candidates[6]?.url).toBe(firstDated);
    expect(candidates[6]?.sources).toEqual(['probe']);
    expect(candidates[7]?.url).toBe(appImageUrl(`${FEED_VERSION}.20261223.1`, 'develop', CUSTOM_BASE));
    expect(candidates[8]?.url).toBe(appImageUrl(`${FEED_VERSION}.20261223.1.1`, 'nightly', CUSTOM_BASE));
    expect(candidates[8]?.version).toBe(`${FEED_VERSION}.20261223.1.1`);
    expect(candidates[10]?.version).toBe(`${FEED_VERSION}.20261223.2`);

    const nextDay = indexOf(candidates, appImageUrl(`${FEED_VERSION}.20261224.1`, 'nightly', CUSTOM_BASE));
    expect(nextDay).toBeGreaterThan(indexOf(candidates, firstDated));
    expect(indexOf(candidates, appImageUrl(`${FEED_VERSION}.20261223.30.1`, 'develop', CUSTOM_BASE))).toBeGreaterThan(0);

    expect(candidates.some((candidate) => candidate.url.includes('0.2.0-beta.1'))).toBe(false);
    expect(candidates[246]?.url).toBe(appImageUrl('0.3.0-rc.5.20261222.1', 'nightly', CUSTOM_BASE));
    expect(candidates.some((candidate) => candidate.version.startsWith(`${HIDDEN_VERSION}.`))).toBe(false);
    expect(candidates.some((candidate) => candidate.version === '0.3.0-rc.5')).toBe(true);
    expect(
      [...new Set(candidates.filter((candidate) => candidate.version.startsWith('0.3.0-rc.4.')).map((candidate) => candidate.version))],
    ).toEqual([HIDDEN_VERSION]);
  });

  it('uses UTC dates for publish date and +1 day', () => {
    const cfg = configFor({ CDN_BASE_URL: CUSTOM_BASE });
    const releases = [makeRelease({ version: '1.2.3', published_at: '2026-12-23T23:59:59Z' })];
    const candidates = generateProbeCandidates(cfg, releases, []);
    expect(candidates.some((candidate) => candidate.version === '1.2.3.20261223.1')).toBe(true);
    expect(candidates.some((candidate) => candidate.version === '1.2.3.20261224.1')).toBe(true);
    expect(candidates.some((candidate) => candidate.version.startsWith('1.2.3.20261225.'))).toBe(false);
    expect(candidates.some((candidate) => candidate.version === '1.2.3.20261224.30.1')).toBe(true);
  });

  it('dedupes repeated issue links by URL and validates version characters', () => {
    const cfg = configFor({ CDN_BASE_URL: CUSTOM_BASE });
    const candidates = generateProbeCandidates(
      cfg,
      [],
      [
        { channel: 'nightly', version: '0.3.0-rc.4.20261218.27' },
        { channel: 'nightly', version: '0.3.0-rc.4.20261218.27' },
        { channel: 'develop', version: 'bad/version' },
      ],
    );
    expect(candidates.filter((candidate) => candidate.version === '0.3.0-rc.4.20261218.27')).toHaveLength(2);
    expect(candidates.some((candidate) => candidate.version === 'bad/version')).toBe(false);
    expect(candidates[0]?.sources).toEqual(['seed', 'github-issue']);
    expect(candidates[0]?.url).toBe(appImageUrl('0.3.0-rc.4.20261218.27', 'nightly', CUSTOM_BASE));
    expect(candidates[1]?.sources).toEqual(['seed']);
    expect(candidates[1]?.url).toBe(appImageUrl('0.3.0-rc.4.20261218.27', 'develop', CUSTOM_BASE));
  });
});

describe('runProbes', () => {
  const state = makeState();
  const firstUrl = appImageUrl('0.4.0', 'nightly');
  const secondUrl = appImageUrl('0.4.0', 'develop');
  const thirdUrl = appImageUrl('0.4.1', 'nightly');

  it('consumes the budget, creates never-referenced builds on 200 and caches failures only', async () => {
    const mock = createMockFetch((url) => {
      if (url === firstUrl) {
        return headOnly(200, {
          'content-length': '411320769',
          'last-modified': 'Wed, 23 Dec 2026 13:24:42 GMT',
          etag: '"etag-appimage"',
        });
      }
      return headOnly(404);
    });
    const candidates: ProbeCandidate[] = [
      { url: firstUrl, channel: 'nightly', version: '0.4.0', sources: ['seed'] },
      { url: secondUrl, channel: 'develop', version: '0.4.0', sources: ['seed', 'probe'] },
      { url: thirdUrl, channel: 'nightly', version: '0.4.1', sources: ['probe'] },
    ];
    const result = await runProbes(mock.fetch, state, candidates, 2, NOW_ISO);
    expect(result.attempted).toBe(2);
    expect(result.found).toBe(1);
    expect(result.createdVersions).toEqual(['0.4.0']);
    expect(result.verifiedKeys).toEqual(['nightly\u00000.4.0']);
    expect(mock.calls).toHaveLength(2);
    expect(mock.calls.every((call) => call.method === 'HEAD')).toBe(true);

    expect(state.builds).toHaveLength(1);
    const build = must(state.builds[0]);
    expect(build).toMatchObject({
      channel: 'nightly',
      version: '0.4.0',
      filename: 'deepseek-harness-0.4.0-linux-x86_64.AppImage',
      url: firstUrl,
      size: 411320769,
      sha512: null,
      release_date: null,
      staging_percentage: null,
      feed_state: 'never-referenced',
      sources: ['seed'],
      first_seen_at: NOW_ISO,
      last_seen_at: NOW_ISO,
      feed_seen_at: null,
      github: null,
    });
    expect(build.verification).toMatchObject({
      status: 'available',
      http_status: 200,
      checked_at: NOW_ISO,
      last_modified: '2026-12-23T13:24:42.000Z',
      etag: '"etag-appimage"',
    });
    expect(state.probe_cache[firstUrl]).toBeUndefined();
    expect(state.probe_cache[secondUrl]).toEqual({ http_status: 404, at: NOW_ISO });
    expect(state.probe_cache[thirdUrl]).toBeUndefined();
  });

  it('skips already-tracked builds but unions their sources without a HEAD', async () => {
    const cached = makeState({
      builds: [makeBuild({ channel: 'nightly', version: '0.4.0', sources: ['feed'] })],
    });
    const mock = createMockFetch(() => {
      throw new Error('must not be called');
    });
    const result = await runProbes(
      mock.fetch,
      cached,
      [{ url: firstUrl, channel: 'nightly', version: '0.4.0', sources: ['github-tag', 'probe'] }],
      5,
      NOW_ISO,
    );
    expect(result.attempted).toBe(0);
    expect(mock.calls).toHaveLength(0);
    expect(must(cached.builds[0]).sources).toEqual(['feed', 'github-tag', 'probe']);
  });

  it('skips URLs already present in probe_cache without spending budget', async () => {
    const cached = makeState({ probe_cache: { [firstUrl]: { http_status: 404, at: '2026-12-24T00:00:00.000Z' } } });
    const mock = createMockFetch(() => {
      throw new Error('must not be called');
    });
    const result = await runProbes(
      mock.fetch,
      cached,
      [{ url: firstUrl, channel: 'nightly', version: '0.4.0', sources: ['seed'] }],
      5,
      NOW_ISO,
    );
    expect(result).toMatchObject({ attempted: 0, found: 0, createdVersions: [], verifiedKeys: [] });
    expect(mock.calls).toHaveLength(0);
  });

  it('does not make any network call with budget 0 and caches 4xx/5xx/error outcomes otherwise', async () => {
    const zero = createMockFetch(() => {
      throw new Error('must not be called');
    });
    const none = await runProbes(
      zero.fetch,
      makeState(),
      [{ url: firstUrl, channel: 'nightly', version: '0.4.0', sources: ['seed'] }],
      0,
      NOW_ISO,
    );
    expect(none.attempted).toBe(0);
    expect(zero.calls).toHaveLength(0);

    const failureState = makeState();
    const failing = createMockFetch((url) => {
      if (url === secondUrl) throw new Error('connect timeout');
      return headOnly(503);
    });
    const result = await runProbes(
      failing.fetch,
      failureState,
      [
        { url: firstUrl, channel: 'nightly', version: '0.4.0', sources: ['seed'] },
        { url: secondUrl, channel: 'develop', version: '0.4.0', sources: ['seed'] },
      ],
      5,
      NOW_ISO,
    );
    expect(result).toMatchObject({ attempted: 2, found: 0 });
    expect(failureState.builds).toHaveLength(0);
    expect(failureState.probe_cache[firstUrl]).toEqual({ http_status: 503, at: NOW_ISO });
    expect(failureState.probe_cache[secondUrl]).toEqual({ http_status: null, at: NOW_ISO });
  });
});

describe('headBuild', () => {
  it('maps 200/404/other/exception outcomes and converts Last-Modified to ISO', async () => {
    const mock = createMockFetch((url) => {
      if (url === 'https://cdn.example/ok') {
        return headOnly(200, {
          'content-length': '42',
          'last-modified': 'Wed, 23 Dec 2026 13:24:42 GMT',
          etag: '"e"',
        });
      }
      if (url === 'https://cdn.example/missing') return headOnly(404);
      if (url === 'https://cdn.example/boom') return headOnly(503);
      throw new Error('network down');
    });
    expect(await headBuild(mock.fetch, 'https://cdn.example/ok')).toEqual({
      status: 'available',
      http_status: 200,
      last_modified: '2026-12-23T13:24:42.000Z',
      etag: '"e"',
      content_length: 42,
      error: null,
    });
    expect(await headBuild(mock.fetch, 'https://cdn.example/missing')).toMatchObject({
      status: 'missing',
      http_status: 404,
      error: null,
    });
    expect(await headBuild(mock.fetch, 'https://cdn.example/boom')).toMatchObject({
      status: 'error',
      http_status: 503,
      error: 'HTTP 503',
    });
    expect(await headBuild(mock.fetch, 'https://cdn.example/broken')).toMatchObject({
      status: 'error',
      http_status: null,
      error: 'network down',
    });
  });
});

describe('pruneProbeCache', () => {
  it('caps the cache at 3000 entries and evicts the oldest `at` first', () => {
    const cache: Record<string, ProbeCacheEntry> = {};
    for (let index = 0; index < 3002; index += 1) {
      const at = new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString();
      cache[`https://cdn.example/u-${index}`] = { http_status: 404, at };
    }
    pruneProbeCache(cache);
    const keys = Object.keys(cache);
    expect(keys).toHaveLength(3000);
    expect(cache['https://cdn.example/u-0']).toBeUndefined();
    expect(cache['https://cdn.example/u-1']).toBeUndefined();
    expect(cache['https://cdn.example/u-2']).toBeDefined();
    expect(cache['https://cdn.example/u-3001']).toBeDefined();

    const small: Record<string, ProbeCacheEntry> = { a: { http_status: 404, at: NOW_ISO } };
    pruneProbeCache(small);
    expect(Object.keys(small)).toEqual(['a']);
  });
});

describe('reverification', () => {
  it('picks up to limit oldest-verified safe builds, skipping verified keys', () => {
    const builds = [
      makeBuild({ channel: 'nightly', version: '0.1.0', verification: { status: 'available', http_status: 200, checked_at: null, last_modified: null, etag: null } }),
      makeBuild({ channel: 'nightly', version: '0.2.0', verification: { status: 'available', http_status: 200, checked_at: null, last_modified: null, etag: null } }),
      makeBuild({ channel: 'develop', version: '0.3.0', verification: { status: 'available', http_status: 200, checked_at: null, last_modified: null, etag: null } }),
      makeBuild({ channel: 'develop', version: '0.4.0', verification: { status: 'available', http_status: 200, checked_at: '2026-12-20T00:00:00.000Z', last_modified: null, etag: null } }),
      makeBuild({ channel: 'nightly', version: '0.5.0', verification: { status: 'available', http_status: 200, checked_at: '2026-12-24T00:00:00.000Z', last_modified: null, etag: null } }),
      makeBuild({ channel: 'nightly', version: '9.0.0', url: 'https://evil.example/app.AppImage', verification: { status: 'available', http_status: 200, checked_at: null, last_modified: null, etag: null } }),
    ];
    const state = makeState({ builds });
    const targets = pickReverifyTargets(state, configFor(), new Set(['nightly\u00000.2.0']), 4);
    expect(targets.map((build) => `${build.channel}@${build.version}`)).toEqual([
      'nightly@0.1.0',
      'develop@0.3.0',
      'develop@0.4.0',
      'nightly@0.5.0',
    ]);
  });

  it('re-HEADs targets, updates verification and reports builds that became missing', async () => {
    const builds = [
      buildWithVerification('nightly', '0.1.0', null),
      buildWithVerification('nightly', '0.2.0', null),
      buildWithVerification('develop', '0.3.0', null),
      buildWithVerification('develop', '0.4.0', '2026-12-20T00:00:00.000Z'),
      buildWithVerification('nightly', '0.5.0', '2026-12-24T00:00:00.000Z'),
    ];
    const state = makeState({ builds });
    const statuses: Record<string, number> = {
      [appImageUrl('0.1.0', 'nightly')]: 404,
      [appImageUrl('0.2.0', 'nightly')]: 200,
      [appImageUrl('0.3.0', 'develop')]: 404,
      [appImageUrl('0.4.0', 'develop')]: 200,
    };
    const mock = createMockFetch((url) => {
      const status = statuses[url] ?? 404;
      if (status === 200) {
        return headOnly(200, {
          'last-modified': 'Thu, 24 Dec 2026 00:00:00 GMT',
          'content-length': '10',
          etag: '"fresh"',
        });
      }
      return headOnly(status);
    });
    const result = await reverifyBuilds(mock.fetch, configFor(), state, NOW_ISO, new Set());
    expect(result.attempted).toBe(4);
    expect(result.missingVersions).toEqual(['0.1.0', '0.3.0']);
    expect(result.checkedKeys).toEqual(['nightly\u00000.2.0', 'nightly\u00000.1.0', 'develop\u00000.3.0', 'develop\u00000.4.0']);
    expect(mock.calls).toHaveLength(4);
    const byVersion = (channel: string, version: string) => must(builds.find((build) => build.channel === channel && build.version === version));
    expect(byVersion('nightly', '0.2.0').verification).toMatchObject({
      status: 'available',
      checked_at: NOW_ISO,
      last_modified: '2026-12-24T00:00:00.000Z',
      etag: '"fresh"',
    });
    expect(byVersion('nightly', '0.1.0').verification).toMatchObject({ status: 'missing', http_status: 404, checked_at: NOW_ISO });
    expect(byVersion('develop', '0.3.0').verification.status).toBe('missing');
    expect(byVersion('develop', '0.4.0').verification.status).toBe('available');
    expect(byVersion('nightly', '0.5.0').verification.checked_at).toBe('2026-12-24T00:00:00.000Z');
  });

  it('is a no-op for an empty state', async () => {
    const mock = createMockFetch(() => {
      throw new Error('must not be called');
    });
    const result = await reverifyBuilds(mock.fetch, configFor(), makeState(), NOW_ISO, new Set());
    expect(result).toEqual({ attempted: 0, missingVersions: [], checkedKeys: [] });
    expect(mock.calls).toHaveLength(0);
  });
});
