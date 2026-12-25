import { describe, expect, it } from 'vitest';
import { cdnFeedUrl } from '../../../src/shared/constants';
import { fetchFeed, parseFeedYaml, resolveFeedBuildUrl } from '../../../src/worker/feeds';
import type { FeedFile } from '../../../src/shared/types';
import {
  CDN_BASE,
  FEED_VERSION,
  NOW_ISO,
  appImageUrl,
  buildFeedYaml,
  configFor,
  createMockFetch,
  makeFeedView,
  must,
} from './helpers';

function parsedValue(yaml: string) {
  const parsed = parseFeedYaml(yaml);
  expect(parsed.ok).toBe(true);
  return must(parsed.ok ? parsed.value : null, 'parsed feed');
}

describe('parseFeedYaml', () => {
  it('parses version, files, releaseDate, stagingPercentage and folded scalars', () => {
    const yaml = buildFeedYaml({
      description: 'first line\nsecond line',
      topSha512: 'top-sha',
      path: 'deepseek-harness-0.4.0-alpha.1-linux-x86_64.AppImage',
    });
    const value = parsedValue(yaml);
    expect(value.version).toBe(FEED_VERSION);
    expect(value.files).toEqual([
      { url: appImageUrl(FEED_VERSION, 'nightly'), sha512: 'file-sha512', size: 411320769 },
    ]);
    expect(value.path).toBe('deepseek-harness-0.4.0-alpha.1-linux-x86_64.AppImage');
    expect(value.sha512).toBe('top-sha');
    expect(value.release_date).toBe('2026-12-23T13:24:42.988Z');
    expect(value.staging_percentage).toBe(100);
  });

  it('defaults stagingPercentage to 100 and tolerates missing files/releaseDate', () => {
    const value = parsedValue(buildFeedYaml({ stagingPercentage: null, url: null, releaseDate: null }));
    expect(value.staging_percentage).toBe(100);
    expect(value.files).toEqual([]);
    expect(value.release_date).toBeNull();
    expect(value.path).toBeNull();
    expect(value.sha512).toBeNull();
  });

  it('parses the official folded-scalar layout with quoted dates and unknown extra fields', () => {
    const raw = [
      'version: 0.4.0-alpha.1',
      'files:',
      '  - url: >-',
      `      ${appImageUrl(FEED_VERSION, 'nightly')}`,
      '    sha512: >-',
      '      file-sha512',
      '    size: 411320769',
      '    blockMapSize: 427973',
      'path: >-',
      `  ${appImageUrl(FEED_VERSION, 'nightly')}`,
      'sha512: >-',
      '  top-sha',
      "releaseDate: '2026-12-23T13:24:42.988Z'",
      'stagingPercentage: 100',
    ].join('\n');
    const value = parsedValue(raw);
    expect(value.version).toBe(FEED_VERSION);
    expect(value.files).toEqual([
      { url: appImageUrl(FEED_VERSION, 'nightly'), sha512: 'file-sha512', size: 411320769 },
    ]);
    expect(value.path).toBe(appImageUrl(FEED_VERSION, 'nightly'));
    expect(value.sha512).toBe('top-sha');
    expect(value.release_date).toBe('2026-12-23T13:24:42.988Z');
    expect(value.staging_percentage).toBe(100);
  });

  it('reads numeric strings for stagingPercentage', () => {
    expect(parsedValue(buildFeedYaml({ stagingPercentage: '75' })).staging_percentage).toBe(75);
    expect(parsedValue(buildFeedYaml({ stagingPercentage: 40 })).staging_percentage).toBe(40);
  });

  it('rejects invalid YAML, non-object documents and missing version', () => {
    expect(parseFeedYaml('version: [unclosed')).toMatchObject({ ok: false });
    expect(parseFeedYaml('- a\n- b')).toMatchObject({ ok: false });
    expect(parseFeedYaml('files: []')).toMatchObject({ ok: false });
  });

  it('rejects feed versions that are not valid semver', () => {
    const parsed = parseFeedYaml(buildFeedYaml({ version: 'not-semver' }));
    expect(parsed.ok).toBe(false);
    expect(parsed.ok ? '' : parsed.error).toContain('invalid feed version');
  });
});

describe('fetchFeed', () => {
  it('fetches the configured feed URL with YAML headers and maps the ok view', async () => {
    const yaml = buildFeedYaml({ channel: 'nightly' });
    const mock = createMockFetch(() =>
      new Response(yaml, {
        status: 200,
        headers: { 'last-modified': 'Wed, 23 Dec 2026 13:24:42 GMT', etag: '"feed-etag"' },
      }),
    );
    const result = await fetchFeed(mock.fetch, configFor(), 'nightly', NOW_ISO);
    expect(mock.calls[0]?.url).toBe(cdnFeedUrl(CDN_BASE, 'nightly'));
    expect(mock.calls[0]?.headers.accept).toContain('application/yaml');
    expect(mock.calls[0]?.headers['cache-control']).toBe('no-cache');
    expect(result.view).toMatchObject({
      channel: 'nightly',
      url: cdnFeedUrl(CDN_BASE, 'nightly'),
      status: 'ok',
      http_status: 200,
      version: FEED_VERSION,
      release_date: '2026-12-23T13:24:42.988Z',
      staging_percentage: 100,
      fetched_at: NOW_ISO,
      last_modified: 'Wed, 23 Dec 2026 13:24:42 GMT',
      etag: '"feed-etag"',
      error: null,
    });
    expect(result.view.files).toHaveLength(1);
    expect(result.path).toBeNull();
    expect(result.sha512Top).toBeNull();
    expect(result.raw).toBe(yaml);
  });

  it('reuses the cached snapshot without parsing when the raw feed text is unchanged', async () => {
    const raw = 'not: [valid yaml';
    const previous = makeFeedView('nightly', {
      status: 'ok',
      http_status: 200,
      version: FEED_VERSION,
      release_date: '2026-12-23T13:24:42.988Z',
      staging_percentage: 100,
      files: [{ url: appImageUrl(FEED_VERSION, 'nightly'), sha512: 'cached-sha', size: 123 }],
      fetched_at: '2026-12-24T00:00:00.000Z',
      last_modified: 'old-last-modified',
      etag: '"old"',
      error: null,
    });
    const mock = createMockFetch(() =>
      new Response(raw, {
        status: 200,
        headers: { 'last-modified': 'Wed, 23 Dec 2026 13:24:42 GMT', etag: '"new"' },
      }),
    );
    const result = await fetchFeed(mock.fetch, configFor(), 'nightly', NOW_ISO, {
      view: previous,
      cache: { raw, path: 'cached-path', sha512_top: 'cached-top' },
    });
    expect(result.view).toMatchObject({
      channel: 'nightly',
      status: 'ok',
      http_status: 200,
      version: FEED_VERSION,
      fetched_at: NOW_ISO,
      last_modified: 'Wed, 23 Dec 2026 13:24:42 GMT',
      etag: '"new"',
      error: null,
    });
    expect(result.view.files).toEqual(previous.files);
    expect(result.path).toBe('cached-path');
    expect(result.sha512Top).toBe('cached-top');
    expect(result.raw).toBe(raw);
  });

  it('parses again when the raw feed text changes and returns raw null on failures', async () => {
    const previous = makeFeedView('nightly', { status: 'ok', version: FEED_VERSION, files: [] });
    const fresh = buildFeedYaml({ channel: 'nightly', version: '0.5.0' });
    const changed = createMockFetch(() => new Response(fresh, { status: 200 }));
    const parsed = await fetchFeed(changed.fetch, configFor(), 'nightly', NOW_ISO, {
      view: previous,
      cache: { raw: buildFeedYaml({ channel: 'nightly' }), path: null, sha512_top: null },
    });
    expect(parsed.view).toMatchObject({ status: 'ok', version: '0.5.0' });
    expect(parsed.raw).toBe(fresh);

    const bad = createMockFetch(() => new Response('version: [oops', { status: 200 }));
    const failed = await fetchFeed(bad.fetch, configFor(), 'nightly', NOW_ISO, {
      view: previous,
      cache: { raw: 'previous', path: null, sha512_top: null },
    });
    expect(failed.view.status).toBe('error');
    expect(failed.raw).toBeNull();
  });

  it('maps 404 to missing and other non-200 to error without throwing', async () => {
    const notFound = createMockFetch(() => new Response('', { status: 404 }));
    const missing = await fetchFeed(notFound.fetch, configFor(), 'stable', NOW_ISO);
    expect(missing.view).toMatchObject({ status: 'missing', http_status: 404, version: null, files: [], error: 'HTTP 404' });
    expect(missing.path).toBeNull();
    expect(missing.sha512Top).toBeNull();

    const banned = createMockFetch(() => new Response('', { status: 503 }));
    const errored = await fetchFeed(banned.fetch, configFor(), 'develop', NOW_ISO);
    expect(errored.view).toMatchObject({ status: 'error', http_status: 503, error: 'HTTP 503' });
  });

  it('maps network exceptions to error with null http_status', async () => {
    const mock = createMockFetch(() => {
      throw new Error('network down');
    });
    const result = await fetchFeed(mock.fetch, configFor(), 'nightly', NOW_ISO);
    expect(result.view).toMatchObject({ status: 'error', http_status: null, error: 'network down' });
  });

  it('maps invalid YAML / invalid version on a 200 response to feed error', async () => {
    const badYaml = createMockFetch(() => new Response('version: [oops', { status: 200 }));
    const yamlResult = await fetchFeed(badYaml.fetch, configFor(), 'nightly', NOW_ISO);
    expect(yamlResult.view.status).toBe('error');
    expect(yamlResult.view.http_status).toBe(200);
    expect(yamlResult.view.error).toContain('invalid YAML');

    const badVersion = createMockFetch(() => new Response(buildFeedYaml({ version: 'nope' }), { status: 200 }));
    const versionResult = await fetchFeed(badVersion.fetch, configFor(), 'nightly', NOW_ISO);
    expect(versionResult.view.status).toBe('error');
    expect(versionResult.view.error).toContain('invalid feed version');
  });
});

describe('resolveFeedBuildUrl', () => {
  const cfg = configFor();
  const filename = `deepseek-harness-${FEED_VERSION}-linux-x86_64.AppImage`;

  it('uses an AppImage URL that lives inside the configured CDN base', () => {
    const files: FeedFile[] = [{ url: appImageUrl(FEED_VERSION, 'nightly'), sha512: null, size: null }];
    expect(resolveFeedBuildUrl(cfg, 'nightly', FEED_VERSION, files, null)).toBe(appImageUrl(FEED_VERSION, 'nightly'));
  });

  it('falls back to the constructed CDN URL for non-CDN or traversal URLs', () => {
    const evil: FeedFile[] = [{ url: 'https://evil.example/app.AppImage', sha512: null, size: null }];
    expect(resolveFeedBuildUrl(cfg, 'nightly', FEED_VERSION, evil, null)).toBe(appImageUrl(FEED_VERSION, 'nightly'));

    const traversal: FeedFile[] = [
      { url: `${CDN_BASE}/../escape/${filename}`, sha512: null, size: null },
      { url: 'https://download.deepseek.com/dsh-desk.evil.example/app.AppImage', sha512: null, size: null },
    ];
    expect(resolveFeedBuildUrl(cfg, 'develop', FEED_VERSION, traversal, null)).toBe(appImageUrl(FEED_VERSION, 'develop'));
  });

  it('resolves a bare AppImage filename into the channel directory', () => {
    const files: FeedFile[] = [{ url: filename, sha512: null, size: null }];
    expect(resolveFeedBuildUrl(cfg, 'nightly', FEED_VERSION, files, null)).toBe(`${CDN_BASE}/bin/linux-x64/${filename}`);
    expect(resolveFeedBuildUrl(cfg, 'develop', FEED_VERSION, files, null)).toBe(
      `${CDN_BASE}/bin/linux-x64/develop/${filename}`,
    );
  });

  it('resolves a relative bin/linux-x64 path and prefers the AppImage file entry', () => {
    const files: FeedFile[] = [
      { url: 'notes.txt', sha512: null, size: null },
      { url: `bin/linux-x64/develop/${filename}`, sha512: null, size: null },
    ];
    expect(resolveFeedBuildUrl(cfg, 'develop', FEED_VERSION, files, null)).toBe(
      `${CDN_BASE}/bin/linux-x64/develop/${filename}`,
    );

    const appImageFirst: FeedFile[] = [
      { url: appImageUrl(FEED_VERSION, 'nightly'), sha512: null, size: null },
      { url: 'notes.txt', sha512: null, size: null },
    ];
    expect(resolveFeedBuildUrl(cfg, 'nightly', FEED_VERSION, appImageFirst, 'notes.txt')).toBe(
      appImageUrl(FEED_VERSION, 'nightly'),
    );
  });

  it('falls back to the top-level path and then construction', () => {
    expect(resolveFeedBuildUrl(cfg, 'nightly', FEED_VERSION, [], filename)).toBe(`${CDN_BASE}/bin/linux-x64/${filename}`);
    expect(resolveFeedBuildUrl(cfg, 'nightly', FEED_VERSION, [], null)).toBe(appImageUrl(FEED_VERSION, 'nightly'));
    expect(resolveFeedBuildUrl(cfg, 'nightly', FEED_VERSION, [], 'https://evil.example/x.AppImage')).toBe(
      appImageUrl(FEED_VERSION, 'nightly'),
    );
  });
});
