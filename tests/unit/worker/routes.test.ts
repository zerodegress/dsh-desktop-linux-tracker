import { beforeEach, describe, expect, it } from 'vitest';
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
import type {
  ChannelView,
  ErrorResponse,
  FeedsResponse,
  HealthResponse,
  LatestResponse,
  OverviewResponse,
  ReleasesResponse,
  VersionsResponse,
} from '../../../src/shared/api';
import type { TrackerState } from '../../../src/shared/types';
import type { Env, FetchLike, WorkerDeps } from '../../../src/worker/env';
import { handleRequest, resetWorkerRuntimeForTests } from '../../../src/worker/index';
import {
  CDN_BASE,
  FEED_VERSION,
  GITHUB_REPO,
  HIDDEN_VERSION,
  NOW,
  NOW_ISO,
  TRACKER_ORIGIN,
  appImageUrl,
  apiPath,
  baseEnv,
  createCtx,
  createMockFetch,
  createUpstreamMock,
  makeBuild,
  makeFeedView,
  makeRelease,
  makeRequest,
  makeState,
  must,
  readJson,
  type FakeContext,
  type MemoryKv,
  MemoryKv as MemoryKvClass,
} from './helpers';

beforeEach(() => {
  resetWorkerRuntimeForTests();
});

const ALPHA = FEED_VERSION;
const ORIGIN = TRACKER_ORIGIN;

function routeState(): TrackerState {
  const releaseUrl = `https://github.com/${GITHUB_REPO}/releases/tag/dsh-v${ALPHA}`;
  const githubAlpha = { tag: `dsh-v${ALPHA}`, release_url: releaseUrl, published_at: '2026-12-23T13:50:08Z', prerelease: false, exact: true };
  return makeState({
    updated_at: NOW_ISO,
    feeds: {
      nightly: makeFeedView('nightly', {
        status: 'ok',
        http_status: 200,
        version: ALPHA,
        release_date: '2026-12-23T13:24:42.988Z',
        staging_percentage: 100,
        files: [{ url: appImageUrl(ALPHA, 'nightly'), sha512: 'sha-nightly', size: 411320769 }],
        last_modified: 'Wed, 23 Dec 2026 13:24:42 GMT',
        etag: '"feed-nightly"',
        error: null,
      }),
      develop: makeFeedView('develop', {
        status: 'ok',
        http_status: 200,
        version: ALPHA,
        release_date: '2026-12-23T13:24:42.988Z',
        staging_percentage: 100,
        files: [{ url: appImageUrl(ALPHA, 'develop'), sha512: 'sha-develop', size: 411320769 }],
        last_modified: 'Wed, 23 Dec 2026 13:24:42 GMT',
        etag: '"feed-develop"',
        error: null,
      }),
      stable: makeFeedView('stable', { status: 'missing', http_status: 404, error: 'HTTP 404' }),
    },
    builds: [
      makeBuild({
        channel: 'nightly',
        version: ALPHA,
        feed_state: 'current',
        sources: ['feed'],
        size: 411320769,
        sha512: 'sha-nightly',
        release_date: '2026-12-23T13:24:42.988Z',
        staging_percentage: 100,
        github: githubAlpha,
        verification: { status: 'available', http_status: 200, checked_at: NOW_ISO, last_modified: '2026-12-23T13:24:42.988Z', etag: '"img-nightly"', error: null },
      }),
      makeBuild({
        channel: 'develop',
        version: ALPHA,
        feed_state: 'current',
        sources: ['feed'],
        size: 411320769,
        sha512: 'sha-develop',
        release_date: '2026-12-23T13:24:42.988Z',
        staging_percentage: 100,
        github: githubAlpha,
        verification: { status: 'available', http_status: 200, checked_at: NOW_ISO, last_modified: '2026-12-23T13:24:55.000Z', etag: '"img-develop"', error: null },
      }),
      makeBuild({
        channel: 'nightly',
        version: HIDDEN_VERSION,
        feed_state: 'never-referenced',
        sources: ['seed', 'github-issue'],
        size: 123,
        sha512: null,
        github: { tag: 'dsh-v0.3.0-rc.4', release_url: `https://github.com/${GITHUB_REPO}/releases/tag/dsh-v0.3.0-rc.4`, published_at: '2026-12-18T10:00:00Z', prerelease: true, exact: false },
        verification: { status: 'available', http_status: 200, checked_at: NOW_ISO, last_modified: '2026-12-18T10:05:00.000Z', etag: '"img-hidden"', error: null },
      }),
      makeBuild({
        channel: 'nightly',
        version: '0.1.0',
        feed_state: 'stale',
        verification: { status: 'missing', http_status: 404, checked_at: NOW_ISO, last_modified: null, etag: null, error: 'HTTP 404' },
      }),
      makeBuild({ channel: 'develop', version: '0.2.0', feed_state: 'stale' }),
    ],
    github: {
      fetched_at: NOW_ISO,
      repo: GITHUB_REPO,
      releases: [
        makeRelease({ version: ALPHA, published_at: '2026-12-23T13:50:08Z' }),
        makeRelease({ version: '0.3.0-rc.4', published_at: '2026-12-18T10:00:00Z', prerelease: true }),
        makeRelease({ version: '0.3.0-rc.5', published_at: '2026-12-22T10:00:00Z', prerelease: true }),
      ],
    },
  });
}

function emptyBuildState(): TrackerState {
  return makeState({
    updated_at: NOW_ISO,
    feeds: {
      nightly: makeFeedView('nightly', { status: 'ok', http_status: 200, version: ALPHA }),
      stable: makeFeedView('stable', { status: 'missing', http_status: 404, error: 'HTTP 404' }),
    },
  });
}

interface Harness {
  env: Env;
  ctx: FakeContext;
  deps: WorkerDeps;
  kv: MemoryKv;
  upstream: ReturnType<typeof createMockFetch>;
}

function seedHarness(state: TrackerState, envOverrides: Partial<Env> = {}, kvOverride?: MemoryKvClass): Harness {
  const kv = kvOverride ?? new MemoryKvClass(state);
  const env = baseEnv(kv, envOverrides);
  const ctx = createCtx();
  const upstream = createMockFetch(() => {
    throw new Error('unexpected upstream call');
  });
  const deps: WorkerDeps = { now: () => NOW, fetch: upstream.fetch };
  return { env, ctx, deps, kv, upstream };
}

async function request(path: string, harness: Harness, init: RequestInit = {}): Promise<Response> {
  return handleRequest(makeRequest(path, init), harness.env, harness.ctx.ctx, harness.deps);
}

async function errorOf(response: Response): Promise<ErrorResponse['error']> {
  const body = await readJson<ErrorResponse>(response);
  return body.error;
}

function expectCors(response: Response): void {
  expect(response.headers.get('access-control-allow-origin')).toBe('*');
  expect(response.headers.get('access-control-expose-headers')).toBe('Location, X-Tracker-Version, X-Tracker-Channel');
  expect(response.headers.get('access-control-allow-methods')).toBe('GET, HEAD, OPTIONS');
  expect(response.headers.get('access-control-allow-headers')).toBe('Accept, Content-Type');
  expect(response.headers.get('x-content-type-options')).toBe('nosniff');
}

function latestPath(suffix: string): string {
  return apiPath(`/nightly${suffix}`);
}

describe('GET latest content negotiation', () => {
  it('serves plain text by default with CORS, cache and security headers', async () => {
    const harness = seedHarness(routeState());
    const response = await request(latestPath('/latest'), harness);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('text/plain; charset=utf-8');
    expect(response.headers.get('cache-control')).toBe('public, max-age=60, stale-while-revalidate=300');
    expectCors(response);
    expect(await response.text()).toBe(`${ALPHA}\n`);
    expect(harness.upstream.calls).toHaveLength(0);
  });

  it('HEAD mirrors GET status and headers without a body', async () => {
    const harness = seedHarness(routeState());
    const get = await request(latestPath('/latest'), harness);
    const head = await request(latestPath('/latest'), harness, { method: 'HEAD' });
    expect(head.status).toBe(200);
    expect(head.headers.get('content-type')).toBe('text/plain; charset=utf-8');
    expect(head.headers.get('cache-control')).toBe(get.headers.get('cache-control'));
    expectCors(head);
    expect(await head.text()).toBe('');
  });

  it('treats dev as the canonical develop channel', async () => {
    const harness = seedHarness(routeState());
    const text = await request(apiPath('/dev/latest'), harness);
    expect(await text.text()).toBe(`${ALPHA}\n`);
    const json = await request(apiPath('/dev/latest?format=json'), harness);
    const body = await readJson<LatestResponse>(json);
    expect(body.channel).toBe('develop');
    expect(body.api.latest).toBe(`${ORIGIN}${apiLatestPath('develop')}`);
    expect(body.download_url).toBe(`${ORIGIN}${apiDownloadVersionPath('develop', ALPHA)}`);
    expect(body.mirrors.map((mirror) => mirror.channel)).toEqual(['nightly']);
    expect((await request(apiPath('/develop/latest'), harness)).status).toBe(200);
  });

  it('negotiates JSON via format=json, Accept, and format=text override', async () => {
    const harness = seedHarness(routeState());
    const viaQuery = await request(latestPath('/latest?format=json'), harness);
    expect(viaQuery.headers.get('content-type')).toBe('application/json; charset=utf-8');
    expect(viaQuery.headers.get('cache-control')).toBe('public, max-age=60, stale-while-revalidate=300');
    expectCors(viaQuery);
    const queryBody = await readJson<LatestResponse>(viaQuery);
    expect(queryBody.version).toBe(ALPHA);
    expect(queryBody.channel).toBe('nightly');
    expect(queryBody.observed_at).toBe(NOW_ISO);
    expect(queryBody.download_url).toBe(`${ORIGIN}${apiDownloadVersionPath('nightly', ALPHA)}`);
    expect(queryBody.api).toEqual({
      latest: `${ORIGIN}${apiLatestPath('nightly')}`,
      download: `${ORIGIN}${apiDownloadLatestPath('nightly')}`,
      versions: `${ORIGIN}${apiVersionsPath('nightly')}`,
    });
    expect(queryBody.github?.tag).toBe(`dsh-v${ALPHA}`);
    expect(queryBody.verification).toEqual({ status: 'available', http_status: 200, checked_at: NOW_ISO, last_modified: '2026-12-23T13:24:42.988Z', etag: '"img-nightly"' });

    const viaAccept = await request(latestPath('/latest'), harness, { headers: { accept: 'application/json' } });
    expect(viaAccept.headers.get('content-type')).toBe('application/json; charset=utf-8');
    expect((await readJson<LatestResponse>(viaAccept)).version).toBe(ALPHA);

    const mixedAccept = await request(latestPath('/latest'), harness, { headers: { accept: 'application/json, text/plain;q=0.5' } });
    expect(mixedAccept.headers.get('content-type')).toBe('application/json; charset=utf-8');

    const forcedText = await request(latestPath('/latest?format=text'), harness, { headers: { accept: 'application/json' } });
    expect(forcedText.headers.get('content-type')).toBe('text/plain; charset=utf-8');
    expect(await forcedText.text()).toBe(`${ALPHA}\n`);

    const queryWins = await request(latestPath('/latest?format=json'), harness, { headers: { accept: 'text/plain' } });
    expect(queryWins.headers.get('content-type')).toBe('application/json; charset=utf-8');

    const headJson = await request(latestPath('/latest?format=json'), harness, { method: 'HEAD' });
    expect(headJson.status).toBe(200);
    expect(headJson.headers.get('content-type')).toBe('application/json; charset=utf-8');
    expect(await headJson.text()).toBe('');
  });

  it('rejects unknown formats with 400 invalid_format on GET and HEAD', async () => {
    const harness = seedHarness(routeState());
    const bad = await request(latestPath('/latest?format=xml'), harness, { headers: { accept: 'application/json' } });
    expect(bad.status).toBe(400);
    expect(bad.headers.get('content-type')).toBe('application/json; charset=utf-8');
    expect(bad.headers.get('cache-control')).toBe('no-store');
    expectCors(bad);
    expect(await errorOf(bad)).toMatchObject({ code: 'invalid_format' });
    const headBad = await request(latestPath('/latest?format=xml'), harness, { method: 'HEAD' });
    expect(headBad.status).toBe(400);
    expect(headBad.headers.get('content-type')).toBe('application/json; charset=utf-8');
    expect(await headBad.text()).toBe('');
    const emptyFormat = await request(latestPath('/latest?format='), harness);
    expect(emptyFormat.status).toBe(200);
    expect(await emptyFormat.text()).toBe(`${ALPHA}\n`);
  });

  it('returns 404 build_not_found when the channel has no usable build', async () => {
    const harness = seedHarness(emptyBuildState());
    const text = await request(latestPath('/latest'), harness);
    expect(text.status).toBe(404);
    expect(text.headers.get('cache-control')).toBe('no-store');
    expectCors(text);
    expect(await errorOf(text)).toMatchObject({ code: 'build_not_found' });
    expect((await request(latestPath('/latest?format=json'), harness)).status).toBe(404);
    const download = await request(latestPath('/download/latest'), harness);
    expect(download.status).toBe(404);
    expect(download.headers.get('location')).toBeNull();
    expect((await errorOf(download)).code).toBe('build_not_found');
    const head = await request(latestPath('/latest'), harness, { method: 'HEAD' });
    expect(head.status).toBe(404);
    expect(await head.text()).toBe('');
  });

  it('falls back to the highest available build when the current build is missing', async () => {
    const state = makeState({
      builds: [
        makeBuild({ channel: 'nightly', version: ALPHA, feed_state: 'current', verification: { status: 'missing', http_status: 404, checked_at: NOW_ISO, last_modified: null, etag: null } }),
        makeBuild({ channel: 'nightly', version: HIDDEN_VERSION, feed_state: 'never-referenced' }),
      ],
    });
    const harness = seedHarness(state);
    expect(await (await request(latestPath('/latest'), harness)).text()).toBe(`${HIDDEN_VERSION}\n`);
  });
});

describe('download redirects', () => {
  it('redirects download/latest to the official CDN URL with tracker headers', async () => {
    const harness = seedHarness(routeState());
    const response = await request(latestPath('/download/latest'), harness);
    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe(appImageUrl(ALPHA, 'nightly'));
    expect(response.headers.get('x-tracker-version')).toBe(ALPHA);
    expect(response.headers.get('x-tracker-channel')).toBe('nightly');
    expect(response.headers.get('cache-control')).toBe('public, max-age=60');
    expectCors(response);
    expect(await response.text()).toBe('');
    expect(harness.upstream.calls).toHaveLength(0);

    const head = await request(latestPath('/download/latest'), harness, { method: 'HEAD' });
    expect(head.status).toBe(302);
    expect(head.headers.get('location')).toBe(appImageUrl(ALPHA, 'nightly'));
    expect(head.headers.get('x-tracker-version')).toBe(ALPHA);
    expect(head.headers.get('x-tracker-channel')).toBe('nightly');
    expect(await head.text()).toBe('');
  });

  it('maps dev to develop in the redirect target and channel header', async () => {
    const harness = seedHarness(routeState());
    const response = await request(apiPath('/dev/download/latest'), harness);
    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe(appImageUrl(ALPHA, 'develop'));
    expect(response.headers.get('x-tracker-channel')).toBe('develop');
    expect(response.headers.get('x-tracker-version')).toBe(ALPHA);
  });

  it('redirects a tracked old version and mirrors it on HEAD', async () => {
    const harness = seedHarness(routeState());
    const response = await request(latestPath(`/download/${HIDDEN_VERSION}`), harness);
    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe(appImageUrl(HIDDEN_VERSION, 'nightly'));
    expect(response.headers.get('x-tracker-version')).toBe(HIDDEN_VERSION);
    expect(response.headers.get('x-tracker-channel')).toBe('nightly');
    const head = await request(latestPath(`/download/${HIDDEN_VERSION}`), harness, { method: 'HEAD' });
    expect(head.status).toBe(302);
    expect(head.headers.get('location')).toBe(appImageUrl(HIDDEN_VERSION, 'nightly'));
    expect(await head.text()).toBe('');
  });

  it('never redirects across channels', async () => {
    const harness = seedHarness(routeState());
    const hiddenOnDevelop = await request(apiPath(`/develop/download/${HIDDEN_VERSION}`), harness);
    expect(hiddenOnDevelop.status).toBe(404);
    expect(hiddenOnDevelop.headers.get('location')).toBeNull();
    const hiddenError = await errorOf(hiddenOnDevelop);
    expect(hiddenError.code).toBe('version_not_found');
    expect(hiddenError.message).toContain('nightly');

    const developOnly = await request(latestPath('/download/0.2.0'), harness);
    expect(developOnly.status).toBe(404);
    expect(developOnly.headers.get('location')).toBeNull();
    const otherError = await errorOf(developOnly);
    expect(otherError.code).toBe('version_not_found');
    expect(otherError.message).toContain('develop');
  });

  it('returns version_unavailable for a tracked build whose verification is missing', async () => {
    const harness = seedHarness(routeState());
    const response = await request(latestPath('/download/0.1.0'), harness);
    expect(response.status).toBe(404);
    expect(response.headers.get('location')).toBeNull();
    expect(await errorOf(response)).toMatchObject({ code: 'version_unavailable' });
  });

  it('rejects invalid and traversal versions with 400 invalid_version and never redirects', async () => {
    const harness = seedHarness(routeState());
    const badVersions = ['%2e%2e%2fetc', '%2e%2e%5cetc', '%252e%252e%252fetc', 'a%2Fb', 'bad%20version', '%E0%A4%A', 'a..%2Fb'];
    for (const raw of badVersions) {
      const response = await request(latestPath(`/download/${raw}`), harness);
      expect(response.status).toBe(400);
      expect(response.headers.get('location')).toBeNull();
      expect(await errorOf(response)).toMatchObject({ code: 'invalid_version' });
      expectCors(response);
    }
    const rawDotDot = await request(latestPath('/download/..'), harness);
    expect(rawDotDot.status).toBe(404);
    expect(rawDotDot.headers.get('location')).toBeNull();
    const unknown = await request(latestPath('/download/nope'), harness);
    expect(unknown.status).toBe(404);
    expect((await errorOf(unknown)).code).toBe('version_not_found');
    expect(unknown.headers.get('location')).toBeNull();
  });

  it('decodes percent-encoded valid versions', async () => {
    const harness = seedHarness(routeState());
    const response = await request(latestPath('/download/0.4.0%2Dalpha.1'), harness);
    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe(appImageUrl(ALPHA, 'nightly'));
    expect(response.headers.get('x-tracker-version')).toBe(ALPHA);
  });

  it('never builds Location from request input or unsafe stored URLs', async () => {
    const unsafe = makeState({
      builds: [
        makeBuild({ channel: 'nightly', version: '1.0.0', feed_state: 'current', url: 'https://evil.example/1.0.0.AppImage' }),
        makeBuild({ channel: 'nightly', version: '1.0.1', feed_state: 'stale', url: `${CDN_BASE}/../escape/1.0.1.AppImage` }),
        makeBuild({ channel: 'nightly', version: '1.0.2', feed_state: 'stale', url: 'https://download.deepseek.com/dsh-desk.evil.example/1.0.2.AppImage' }),
        makeBuild({ channel: 'nightly', version: '1.0.3', feed_state: 'stale', url: 'https://evil.example/x.AppImage' }),
      ],
    });
    const harness = seedHarness(unsafe);
    const latest = await request(latestPath('/download/latest?url=https%3A%2F%2Fevil.example'), harness);
    expect(latest.status).toBe(302);
    expect(latest.headers.get('location')).toBe(appImageUrl('1.0.0', 'nightly'));
    expect(latest.headers.get('location')).not.toContain('evil');
    for (const version of ['1.0.1', '1.0.2', '1.0.3']) {
      const response = await request(latestPath(`/download/${version}`), harness);
      expect(response.status).toBe(302);
      expect(response.headers.get('location')).toBe(appImageUrl(version, 'nightly'));
      expect(response.headers.get('location')).not.toContain('evil');
    }

    const poison = makeState({
      builds: [makeBuild({ channel: 'nightly', version: '../evil', feed_state: 'current', url: 'https://evil.example/x.AppImage' })],
    });
    const poisonHarness = seedHarness(poison);
    const refused = await request(latestPath('/download/latest'), poisonHarness);
    expect(refused.status).toBe(500);
    expect(refused.headers.get('location')).toBeNull();
    expect(await errorOf(refused)).toMatchObject({ code: 'internal_error' });
  });
});

describe('channel errors', () => {
  it('maps unavailable channels (stable/latest/beta/rc) to 404 channel_unavailable', async () => {
    const harness = seedHarness(routeState());
    for (const channel of ['stable', 'latest', 'beta', 'rc']) {
      const response = await request(apiPath(`/${channel}/latest`), harness);
      expect(response.status).toBe(404);
      expectCors(response);
      expect(response.headers.get('cache-control')).toBe('no-store');
      const error = await errorOf(response);
      expect(error.code).toBe('channel_unavailable');
      expect(error.valid_channels).toBeUndefined();
    }
    const stable = await request(apiPath('/stable/latest'), harness);
    const error = await errorOf(stable);
    expect(error.message).toContain('stable');
    expect((await request(apiPath('/stable/download/latest'), harness)).status).toBe(404);
    expect(harness.upstream.calls).toHaveLength(0);
  });

  it('maps unknown and differently-cased channels to 404 unknown_channel with valid_channels', async () => {
    const harness = seedHarness(routeState());
    for (const path of ['/bogus/latest', '/Nightly/latest', '/devv/download/latest', '/bogus']) {
      const response = await request(apiPath(path), harness);
      expect(response.status).toBe(404);
      expectCors(response);
      const error = await errorOf(response);
      expect(error.code).toBe('unknown_channel');
      expect(error.valid_channels).toEqual(['nightly', 'develop', 'dev']);
      expect(error.message.length).toBeGreaterThan(0);
    }
    const head = await request(apiPath('/bogus/latest'), harness, { method: 'HEAD' });
    expect(head.status).toBe(404);
    expect(head.headers.get('content-type')).toBe('application/json; charset=utf-8');
    expect(await head.text()).toBe('');
  });

  it('validates the channel before loading state or triggering a sync', async () => {
    const env = baseEnv();
    const ctx = createCtx();
    const upstream = createMockFetch(() => {
      throw new Error('must not sync for invalid channels');
    });
    const deps: WorkerDeps = { now: () => NOW, fetch: upstream.fetch };
    const stable = await handleRequest(makeRequest(apiPath('/stable/latest')), env, ctx.ctx, deps);
    expect(stable.status).toBe(404);
    expect((await errorOf(stable)).code).toBe('channel_unavailable');
    const bogus = await handleRequest(makeRequest(apiPath('/bogus/versions')), env, ctx.ctx, deps);
    expect((await errorOf(bogus)).code).toBe('unknown_channel');
    expect(upstream.calls).toHaveLength(0);
    expect(ctx.pending).toHaveLength(0);
  });
});

describe('JSON endpoints', () => {
  it('serves versions semver-descending with views, mirrors and github links', async () => {
    const harness = seedHarness(routeState());
    const response = await request(apiPath('/nightly/versions'), harness);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('application/json; charset=utf-8');
    expect(response.headers.get('cache-control')).toBe('public, max-age=60, stale-while-revalidate=300');
    expectCors(response);
    const body = await readJson<VersionsResponse>(response);
    expect(body.channel).toBe('nightly');
    expect(body.latest).toBe(ALPHA);
    expect(body.count).toBe(3);
    expect(body.versions.map((build) => build.version)).toEqual([ALPHA, HIDDEN_VERSION, '0.1.0']);
    expect(body.observed_at).toBe(NOW_ISO);
    expect(body.feed.version).toBe(ALPHA);

    const alpha = must(body.versions[0]);
    expect(alpha.download_url).toBe(`${ORIGIN}${apiDownloadVersionPath('nightly', ALPHA)}`);
    expect(alpha.mirrors).toEqual([
      {
        channel: 'develop',
        url: appImageUrl(ALPHA, 'develop'),
        download_url: `${ORIGIN}${apiDownloadVersionPath('develop', ALPHA)}`,
      },
    ]);
    expect(alpha.github?.tag).toBe(`dsh-v${ALPHA}`);

    const hidden = must(body.versions[1]);
    expect(hidden.feed_state).toBe('never-referenced');
    expect(hidden.verification.status).toBe('available');
    expect(hidden.sources).toEqual(['seed', 'github-issue']);
    expect(hidden.github).toMatchObject({ tag: 'dsh-v0.3.0-rc.4', exact: false });
    expect(hidden.mirrors).toEqual([]);
    expect(hidden.download_url).toBe(`${ORIGIN}${apiDownloadVersionPath('nightly', HIDDEN_VERSION)}`);

    const develop = await readJson<VersionsResponse>(await request(apiPath('/dev/versions'), harness));
    expect(develop.channel).toBe('develop');
    expect(develop.latest).toBe(ALPHA);
    expect(develop.versions.map((build) => build.version)).toEqual([ALPHA, '0.2.0']);
    expect(develop.count).toBe(2);

    const head = await request(apiPath('/nightly/versions'), harness, { method: 'HEAD' });
    expect(head.status).toBe(200);
    expect(head.headers.get('content-type')).toBe('application/json; charset=utf-8');
    expect(await head.text()).toBe('');
  });

  it('serves channel views with absolute api links', async () => {
    const harness = seedHarness(routeState());
    const response = await request(apiPath('/nightly'), harness);
    expect(response.status).toBe(200);
    expectCors(response);
    const body = await readJson<ChannelView>(response);
    expect(body.channel).toBe('nightly');
    expect(body.latest?.version).toBe(ALPHA);
    expect(body.count).toBe(3);
    expect(body.versions.map((build) => build.version)).toEqual([ALPHA, HIDDEN_VERSION, '0.1.0']);
    expect(body.feed.channel).toBe('nightly');
    expect(body.api).toEqual({
      latest: `${ORIGIN}${apiLatestPath('nightly')}`,
      latest_json: `${ORIGIN}${apiLatestPath('nightly')}?format=json`,
      download_latest: `${ORIGIN}${apiDownloadLatestPath('nightly')}`,
      download_version: `${ORIGIN}${API_PREFIX}/nightly/download/{version}`,
      versions: `${ORIGIN}${apiVersionsPath('nightly')}`,
      channel: `${ORIGIN}${API_PREFIX}/nightly`,
    });
    const develop = await readJson<ChannelView>(await request(apiPath('/dev'), harness));
    expect(develop.channel).toBe('develop');
    expect(develop.api.channel).toBe(`${ORIGIN}${API_PREFIX}/develop`);
  });

  it('serves the same overview on the base path and /overview with contract stats', async () => {
    const harness = seedHarness(routeState());
    const base = await request(API_PREFIX, harness);
    const named = await request(apiPath('/overview'), harness);
    expect(base.status).toBe(200);
    expect(named.status).toBe(200);
    expectCors(base);
    expect(base.headers.get('content-type')).toBe('application/json; charset=utf-8');
    expect(base.headers.get('cache-control')).toBe('public, max-age=60, stale-while-revalidate=300');
    const overview = await readJson<OverviewResponse>(base);
    expect(await readJson<OverviewResponse>(named)).toEqual(overview);
    expect(overview.site).toEqual({
      name: SITE_NAME,
      unofficial: true,
      disclaimer: DISCLAIMER,
      disclaimer_en: 'Unofficial community project; not affiliated with DeepSeek. Downloads link directly to the official CDN.',
      upstream_site: UPSTREAM_SITE_URL,
      upstream_repo: UPSTREAM_REPO_URL,
    });
    expect(overview.generated_at).toBe(NOW_ISO);
    expect(overview.state_updated_at).toBe(NOW_ISO);
    expect(Object.keys(overview.channels)).toEqual(['nightly', 'develop']);
    expect(overview.channels.nightly.latest?.version).toBe(ALPHA);
    expect(overview.channels.develop.latest?.version).toBe(ALPHA);
    expect(Object.keys(overview.feeds)).toEqual(['nightly', 'develop', 'stable']);
    expect(overview.feeds.stable).toMatchObject({ status: 'missing', http_status: 404 });
    expect(overview.builds).toHaveLength(5);
    expect(overview.builds.map((build) => build.version)).toEqual([ALPHA, HIDDEN_VERSION, '0.1.0', ALPHA, '0.2.0']);
    expect(overview.hidden_builds.map((build) => build.version)).toEqual([HIDDEN_VERSION]);
    expect(overview.hidden_builds[0]?.sources).toEqual(['seed', 'github-issue']);
    expect(overview.stats).toEqual({
      total_builds: 5,
      hidden_builds: 1,
      releases: 3,
      releases_with_linux_appimage: 2,
      latest_nightly: ALPHA,
      latest_develop: ALPHA,
      hidden_versions: [HIDDEN_VERSION],
      stored_source: 'kv',
    });
    expect(overview.sync).toBeNull();
    expect(overview.github?.repo).toBe(GITHUB_REPO);
    expect(overview.github?.fetched_at).toBe(NOW_ISO);
    const releases = must(overview.github).releases;
    expect(releases.map((release) => release.tag)).toEqual([`dsh-v${ALPHA}`, 'dsh-v0.3.0-rc.4', 'dsh-v0.3.0-rc.5']);
    expect(releases[0]?.linux_appimage).toBe(true);
    expect(releases[0]?.feed_referenced).toBe(true);
    expect(releases[0]?.cdn_builds.map((build) => build.channel)).toEqual(['nightly', 'develop']);
    expect(releases[0]?.cdn_builds[0]?.download_url).toBe(`${ORIGIN}${apiDownloadVersionPath('nightly', ALPHA)}`);
    expect(releases[0]?.lag_hours).toBe(-0.42);
    expect(releases[1]?.dated_builds).toEqual([HIDDEN_VERSION]);
    expect(releases[1]?.linux_appimage).toBe(true);
    expect(releases[1]?.feed_referenced).toBe(false);
    expect(releases[2]).toMatchObject({ linux_appimage: false, feed_referenced: false, cdn_builds: [], dated_builds: [], lag_hours: null });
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
  });

  it('serves feeds, github releases on both routes, and health', async () => {
    const harness = seedHarness(routeState());
    const feedsResponse = await request(apiPath('/feeds'), harness);
    expect(feedsResponse.status).toBe(200);
    expectCors(feedsResponse);
    const feeds = await readJson<FeedsResponse>(feedsResponse);
    expect(feeds.observed_at).toBe(NOW_ISO);
    expect(Object.keys(feeds.feeds)).toEqual(['nightly', 'develop', 'stable']);
    expect(feeds.feeds.nightly).toMatchObject({ status: 'ok', version: ALPHA, http_status: 200 });
    expect(feeds.feeds.stable).toMatchObject({ status: 'missing', http_status: 404, error: 'HTTP 404' });

    const githubA = await request(apiPath('/github'), harness);
    const githubB = await request('/v1/github/releases', harness);
    expect(githubA.status).toBe(200);
    expect(githubB.status).toBe(200);
    expectCors(githubA);
    const releases = await readJson<ReleasesResponse>(githubA);
    expect(await readJson<ReleasesResponse>(githubB)).toEqual(releases);
    expect(releases.fetched_at).toBe(NOW_ISO);
    expect(releases.repo).toBe(GITHUB_REPO);
    expect(releases.releases).toHaveLength(3);
    expect(releases.releases[0]?.tag).toBe(`dsh-v${ALPHA}`);

    const healthResponse = await request('/v1/health', harness);
    expect(healthResponse.status).toBe(200);
    expectCors(healthResponse);
    expect(healthResponse.headers.get('content-type')).toBe('application/json; charset=utf-8');
    expect(healthResponse.headers.get('cache-control')).toBe('no-store');
    const health = await readJson<HealthResponse>(healthResponse);
    expect(health).toEqual({
      status: 'ok',
      service: 'dsh-desktop-linux-tracker',
      version: '1',
      now: NOW_ISO,
      state_updated_at: NOW_ISO,
      channels: { nightly: ALPHA, develop: ALPHA },
    });
    const headHealth = await request('/v1/health', harness, { method: 'HEAD' });
    expect(headHealth.status).toBe(200);
    expect(headHealth.headers.get('cache-control')).toBe('no-store');
    expect(headHealth.headers.get('content-type')).toBe('application/json; charset=utf-8');
    expect(await headHealth.text()).toBe('');
  });

  it('uses SITE_ORIGIN for API links when configured but not for redirects', async () => {
    const harness = seedHarness(routeState(), { SITE_ORIGIN: 'https://site.example/' });
    const latest = await readJson<LatestResponse>(await request(latestPath('/latest?format=json'), harness));
    expect(latest.download_url).toBe(`https://site.example${apiDownloadVersionPath('nightly', ALPHA)}`);
    expect(latest.api.latest).toBe(`https://site.example${apiLatestPath('nightly')}`);
    const overview = await readJson<OverviewResponse>(await request(API_PREFIX, harness));
    expect(overview.api.base).toBe(`https://site.example${API_PREFIX}`);
    expect(overview.channels.nightly.api.latest).toBe(`https://site.example${apiLatestPath('nightly')}`);
    const redirect = await request(latestPath('/download/latest'), harness);
    expect(redirect.headers.get('location')).toBe(appImageUrl(ALPHA, 'nightly'));
  });
});

describe('methods, OPTIONS, unknown routes and non-API requests', () => {
  it('answers OPTIONS on every /v1 path with 204 + CORS', async () => {
    const harness = seedHarness(routeState());
    for (const path of [
      latestPath('/latest'),
      latestPath('/download/latest'),
      '/v1/health',
      '/v1/github/releases',
      '/v1/nope',
    ]) {
      const response = await request(path, harness, { method: 'OPTIONS' });
      expect(response.status).toBe(204);
      expect(await response.text()).toBe('');
      expectCors(response);
    }
    expect(harness.upstream.calls).toHaveLength(0);
  });

  it('returns 405 + Allow for unsupported methods on matched routes', async () => {
    const harness = seedHarness(routeState());
    const postLatest = await request(latestPath('/latest'), harness, { method: 'POST' });
    expect(postLatest.status).toBe(405);
    expect(postLatest.headers.get('allow')).toBe('GET, HEAD, OPTIONS');
    expect(postLatest.headers.get('cache-control')).toBe('no-store');
    expectCors(postLatest);
    expect(await errorOf(postLatest)).toMatchObject({ code: 'method_not_allowed' });
    for (const [path, method] of [
      ['/v1/health', 'PUT'],
      [latestPath('/download/latest'), 'DELETE'],
      ['/v1/github/releases', 'PATCH'],
      [apiPath('/nightly/versions'), 'POST'],
    ] as const) {
      const response = await request(path, harness, { method });
      expect(response.status).toBe(405);
      expect(response.headers.get('allow')).toBe('GET, HEAD, OPTIONS');
      expect((await errorOf(response)).code).toBe('method_not_allowed');
    }
    const postUnknown = await request('/v1/nope', harness, { method: 'POST' });
    expect(postUnknown.status).toBe(404);
    expect((await errorOf(postUnknown)).code).toBe('not_found');
  });

  it('returns 404 not_found JSON with CORS for unknown /v1 paths', async () => {
    const harness = seedHarness(routeState());
    for (const path of ['/v1/nope', '/v1', '/v1/health/', '/v1/health/extra', latestPath('/unknown'), latestPath('/download/a/b'), latestPath('/latest/')]) {
      const response = await request(path, harness);
      expect(response.status).toBe(404);
      expectCors(response);
      expect(response.headers.get('cache-control')).toBe('no-store');
      expect(await errorOf(response)).toMatchObject({ code: 'not_found' });
    }
    const head = await request('/v1/nope', harness, { method: 'HEAD' });
    expect(head.status).toBe(404);
    expect(head.headers.get('content-type')).toBe('application/json; charset=utf-8');
    expect(await head.text()).toBe('');
  });

  it('serves non-/v1 requests from ASSETS when bound, else 404 JSON', async () => {
    const harness = seedHarness(routeState());
    const notFound = await request('/', harness);
    expect(notFound.status).toBe(404);
    expect(notFound.headers.get('content-type')).toBe('application/json; charset=utf-8');
    expect(notFound.headers.get('access-control-allow-origin')).toBeNull();
    expect(await errorOf(notFound)).toMatchObject({ code: 'not_found' });
    const head = await request('/', harness, { method: 'HEAD' });
    expect(head.status).toBe(404);
    expect(await head.text()).toBe('');

    const seen: { url: string; method: string }[] = [];
    const assetEnv: Env = {
      ...harness.env,
      ASSETS: {
        async fetch(req: Request): Promise<Response> {
          seen.push({ url: req.url, method: req.method });
          return new Response(`asset:${new URL(req.url).pathname}`, { status: 200, headers: { 'content-type': 'text/html' } });
        },
      },
    };
    const direct = await handleRequest(makeRequest('/history'), assetEnv, harness.ctx.ctx, harness.deps);
    expect(direct.status).toBe(200);
    expect(direct.headers.get('content-type')).toBe('text/html');
    expect(direct.headers.get('access-control-allow-origin')).toBeNull();
    expect(await direct.text()).toBe('asset:/history');
    const post = await handleRequest(makeRequest('/api', { method: 'POST' }), assetEnv, harness.ctx.ctx, harness.deps);
    expect(post.status).toBe(200);
    expect(seen.map((entry) => `${entry.method} ${entry.url}`)).toEqual([
      `GET ${ORIGIN}/history`,
      `POST ${ORIGIN}/api`,
    ]);

    const failingAssets: Env = {
      ...harness.env,
      ASSETS: {
        async fetch(): Promise<Response> {
          throw new Error('asset failure');
        },
      },
    };
    const failure = await handleRequest(makeRequest('/'), failingAssets, harness.ctx.ctx, harness.deps);
    expect(failure.status).toBe(500);
    expect(failure.headers.get('access-control-allow-origin')).toBeNull();
    expect(await errorOf(failure)).toMatchObject({ code: 'internal_error' });
  });
});

describe('state lifecycle, KV fallback and refresh', () => {
  it('awaits a cold-start sync, persists KV and reports stored_source kv', async () => {
    const kv = new MemoryKvClass();
    const env = baseEnv(kv);
    const ctx = createCtx();
    const upstream = createUpstreamMock();
    const deps: WorkerDeps = { now: () => NOW, fetch: upstream.fetch };
    const latest = await handleRequest(makeRequest(apiPath('/nightly/latest')), env, ctx.ctx, deps);
    expect(latest.status).toBe(200);
    expect(await latest.text()).toBe(`${ALPHA}\n`);
    expect(ctx.pending).toHaveLength(0);
    expect(upstream.calls.length).toBeGreaterThan(0);

    const saved = JSON.parse(must(kv.store.get('state'), 'kv state')) as TrackerState;
    expect(saved.schema_version).toBe(1);
    expect(saved.updated_at).toBe(NOW_ISO);
    expect(saved.last_sync).toMatchObject({ trigger: 'request', new_versions: expect.arrayContaining([ALPHA, HIDDEN_VERSION]) as unknown });
    expect(saved.feeds.nightly.status).toBe('ok');
    expect(saved.feeds.stable.status).toBe('missing');
    expect(saved.builds.some((build) => build.version === HIDDEN_VERSION && build.feed_state === 'never-referenced')).toBe(true);

    const overview = await readJson<OverviewResponse>(await handleRequest(makeRequest(API_PREFIX), env, ctx.ctx, deps));
    expect(overview.stats.stored_source).toBe('kv');
    expect(overview.stats.hidden_builds).toBe(1);
    expect(overview.hidden_builds[0]?.version).toBe(HIDDEN_VERSION);
    expect(overview.hidden_builds[0]?.sources).toEqual(['seed', 'github-tag', 'github-issue']);
    expect(overview.feeds.stable.status).toBe('missing');
    expect(overview.channels.nightly.latest?.version).toBe(ALPHA);
    expect(overview.channels.nightly.latest?.github?.tag).toBe(`dsh-v${ALPHA}`);
  });

  it('rebuilds issue-derived and probe URLs from CDN_BASE_URL, never from canonical text', async () => {
    const customBase = 'http://127.0.0.1:5555/dsh-desk';
    const kv = new MemoryKvClass();
    const env = baseEnv(kv, { CDN_BASE_URL: customBase });
    const ctx = createCtx();
    const upstream = createUpstreamMock({
      includeDefaultAvailable: false,
      availableUrls: [
        appImageUrl(ALPHA, 'nightly', customBase),
        appImageUrl(ALPHA, 'develop', customBase),
        appImageUrl(HIDDEN_VERSION, 'nightly', customBase),
      ],
    });
    const deps: WorkerDeps = { now: () => NOW, fetch: upstream.fetch };
    const latest = await handleRequest(makeRequest(apiPath('/nightly/latest')), env, ctx.ctx, deps);
    expect(await latest.text()).toBe(`${ALPHA}\n`);
    expect(upstream.calls.length).toBeGreaterThan(0);
    expect(upstream.calls.some((call) => call.url.startsWith('https://download.deepseek.com/'))).toBe(false);
    expect(upstream.calls.every((call) => call.url.startsWith(customBase) || call.url.startsWith('https://api.github.com/'))).toBe(true);

    const saved = JSON.parse(must(kv.store.get('state'), 'kv state')) as TrackerState;
    expect(saved.feeds.nightly.url.startsWith(customBase)).toBe(true);
    for (const build of saved.builds) {
      expect(build.url.startsWith(`${customBase}/bin/linux-x64/`)).toBe(true);
    }
    const hidden = must(saved.builds.find((build) => build.channel === 'nightly' && build.version === HIDDEN_VERSION));
    expect(hidden.feed_state).toBe('never-referenced');
    expect(hidden.sources).toEqual(['seed', 'github-tag', 'github-issue']);
    const alpha = must(saved.builds.find((build) => build.channel === 'nightly' && build.version === ALPHA));
    expect(alpha.url).toBe(appImageUrl(ALPHA, 'nightly', customBase));
    expect(alpha.sha512).toBe('file-sha512');
    expect(alpha.size).toBe(411320769);
  });

  it('serves stale state immediately and refreshes once via waitUntil (deduped)', async () => {
    const kv = new MemoryKvClass(makeState({ updated_at: '2026-12-24T22:00:00.000Z', builds: [makeBuild({ channel: 'nightly', version: ALPHA })] }));
    const env = baseEnv(kv, { SYNC_INTERVAL_MINUTES: '30' });
    const ctx = createCtx();
    const upstream = createUpstreamMock({ nightlyVersion: '0.5.0', developVersion: '0.5.0' });
    let releaseGate: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      releaseGate = () => resolve();
    });
    const fetchWithGate: FetchLike = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith('/feeds/linux-x64/nightly-linux.yml')) await gate;
      return upstream.fetch(input, init);
    };
    const deps: WorkerDeps = { now: () => NOW, fetch: fetchWithGate };

    const first = await handleRequest(makeRequest(apiPath('/nightly/latest')), env, ctx.ctx, deps);
    expect(await first.text()).toBe(`${ALPHA}\n`);
    expect(ctx.pending).toHaveLength(1);
    const second = await handleRequest(makeRequest(apiPath('/nightly/latest')), env, ctx.ctx, deps);
    expect(await second.text()).toBe(`${ALPHA}\n`);
    expect(ctx.pending).toHaveLength(2);

    must(releaseGate, 'release gate')();
    await ctx.settle();
    expect(upstream.urls('GET').filter((url) => url.endsWith('/feeds/linux-x64/nightly-linux.yml'))).toHaveLength(1);
    const saved = JSON.parse(must(kv.store.get('state'), 'kv state')) as TrackerState;
    expect(saved.updated_at).toBe(NOW_ISO);
    expect(saved.last_sync?.trigger).toBe('request');
    expect(saved.sync_history).toHaveLength(1);
    const nightlyLatest = must(saved.builds.find((build) => build.channel === 'nightly' && build.feed_state === 'current'));
    expect(nightlyLatest.version).toBe('0.5.0');

    const third = await handleRequest(makeRequest(apiPath('/nightly/latest')), env, ctx.ctx, deps);
    expect(await third.text()).toBe('0.5.0\n');
    expect(ctx.pending).toHaveLength(0);
  });

  it('SYNC_INTERVAL_MINUTES=0 refreshes after every request once state exists', async () => {
    const kv = new MemoryKvClass();
    const env = baseEnv(kv, { SYNC_INTERVAL_MINUTES: '0' });
    const ctx = createCtx();
    const upstream = createUpstreamMock();
    const deps: WorkerDeps = { now: () => NOW, fetch: upstream.fetch };
    const cold = await handleRequest(makeRequest(apiPath('/nightly/latest')), env, ctx.ctx, deps);
    expect(await cold.text()).toBe(`${ALPHA}\n`);
    expect(ctx.pending).toHaveLength(0);
    const feedCallsAfterCold = upstream.urls('GET').filter((url) => url.includes('/feeds/linux-x64/')).length;
    expect(feedCallsAfterCold).toBe(3);

    const warm = await handleRequest(makeRequest(apiPath('/nightly/latest')), env, ctx.ctx, deps);
    expect(warm.status).toBe(200);
    expect(await warm.text()).toBe(`${ALPHA}\n`);
    expect(ctx.pending).toHaveLength(1);
    await ctx.settle();
    expect(upstream.urls('GET').filter((url) => url.includes('/feeds/linux-x64/')).length).toBe(6);
    const saved = JSON.parse(must(kv.store.get('state'), 'kv state')) as TrackerState;
    expect(saved.sync_history).toHaveLength(2);
  });

  it('falls back to module memory when TRACKER_KV is absent or failing', async () => {
    const noKvEnv = baseEnv();
    const noKvCtx = createCtx();
    const noKvUpstream = createUpstreamMock();
    const noKvDeps: WorkerDeps = { now: () => NOW, fetch: noKvUpstream.fetch };
    const overview = await handleRequest(makeRequest(API_PREFIX), noKvEnv, noKvCtx.ctx, noKvDeps);
    expect(overview.status).toBe(200);
    expect((await readJson<OverviewResponse>(overview)).stats.stored_source).toBe('memory');
    const latest = await handleRequest(makeRequest(apiPath('/nightly/latest')), noKvEnv, noKvCtx.ctx, noKvDeps);
    expect(await latest.text()).toBe(`${ALPHA}\n`);
    const callsAfter = noKvUpstream.calls.length;
    const again = await handleRequest(makeRequest(apiPath('/develop/latest')), noKvEnv, noKvCtx.ctx, noKvDeps);
    expect(await again.text()).toBe(`${ALPHA}\n`);
    expect(noKvUpstream.calls.length).toBe(callsAfter);

    resetWorkerRuntimeForTests();
    const kv = new MemoryKvClass();
    kv.failGet = true;
    kv.failPut = true;
    const failingEnv = baseEnv(kv, { SYNC_INTERVAL_MINUTES: '0' });
    const failingCtx = createCtx();
    const failingUpstream = createUpstreamMock();
    const failingDeps: WorkerDeps = { now: () => NOW, fetch: failingUpstream.fetch };
    const failingOverview = await handleRequest(makeRequest(API_PREFIX), failingEnv, failingCtx.ctx, failingDeps);
    expect(failingOverview.status).toBe(200);
    expect((await readJson<OverviewResponse>(failingOverview)).stats.stored_source).toBe('memory');
    expect(kv.store.size).toBe(0);
    expect(failingCtx.pending).toHaveLength(0);

    kv.failGet = false;
    kv.failPut = false;
    const refresh = await handleRequest(makeRequest(API_PREFIX), failingEnv, failingCtx.ctx, failingDeps);
    expect((await readJson<OverviewResponse>(refresh)).stats.stored_source).toBe('memory');
    expect(failingCtx.pending).toHaveLength(1);
    await failingCtx.settle();
    expect(kv.store.has('state')).toBe(true);
    const afterRecovery = await handleRequest(makeRequest(API_PREFIX), failingEnv, failingCtx.ctx, failingDeps);
    expect((await readJson<OverviewResponse>(afterRecovery)).stats.stored_source).toBe('kv');
    await failingCtx.settle();
  });

  it('falls back to memory when KV reads start failing after a successful sync', async () => {
    const kv = new MemoryKvClass();
    const env = baseEnv(kv);
    const ctx = createCtx();
    const upstream = createUpstreamMock();
    const deps: WorkerDeps = { now: () => NOW, fetch: upstream.fetch };
    const cold = await handleRequest(makeRequest(apiPath('/nightly/latest')), env, ctx.ctx, deps);
    expect(cold.status).toBe(200);
    const callsAfterCold = upstream.calls.length;
    kv.failGet = true;
    const overview = await handleRequest(makeRequest(API_PREFIX), env, ctx.ctx, deps);
    expect((await readJson<OverviewResponse>(overview)).stats.stored_source).toBe('memory');
    expect(upstream.calls.length).toBe(callsAfterCold);
  });

  it('starts from an empty state when KV holds an unsupported schema_version', async () => {
    const kv = new MemoryKvClass({ schema_version: 2, builds: [], feeds: {} });
    const env = baseEnv(kv);
    const ctx = createCtx();
    const upstream = createUpstreamMock();
    const deps: WorkerDeps = { now: () => NOW, fetch: upstream.fetch };
    const response = await handleRequest(makeRequest(apiPath('/nightly/latest')), env, ctx.ctx, deps);
    expect(await response.text()).toBe(`${ALPHA}\n`);
    const saved = JSON.parse(must(kv.store.get('state'), 'kv state')) as TrackerState;
    expect(saved.schema_version).toBe(1);
    expect(saved.builds.some((build) => build.version === ALPHA)).toBe(true);
    expect(saved.builds.some((build) => build.version === HIDDEN_VERSION)).toBe(true);
  });

  it('returns 503 upstream_unavailable when a cold-start sync rejects', async () => {
    const kv = new MemoryKvClass();
    const env = baseEnv(kv);
    const ctx = createCtx();
    const malformed = createMockFetch(() => undefined as unknown as Response);
    const deps: WorkerDeps = { now: () => NOW, fetch: malformed.fetch };
    const response = await handleRequest(makeRequest(apiPath('/nightly/latest?format=json')), env, ctx.ctx, deps);
    expect(response.status).toBe(503);
    expect(response.headers.get('content-type')).toBe('application/json; charset=utf-8');
    expect(response.headers.get('cache-control')).toBe('no-store');
    expectCors(response);
    expect(await errorOf(response)).toMatchObject({ code: 'upstream_unavailable' });
    const head = await handleRequest(makeRequest(apiPath('/nightly/latest'), { method: 'HEAD' }), env, ctx.ctx, deps);
    expect(head.status).toBe(503);
    expect(await head.text()).toBe('');
  });
});
