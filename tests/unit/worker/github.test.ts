import { describe, expect, it } from 'vitest';
import {
  extractIssueCandidates,
  fetchGithubReleases,
  fetchGithubTags,
  fetchIssueSearch,
  findReleaseForBuild,
  linkBuildsToReleases,
  mapGithubRelease,
  mergeGithubTags,
} from '../../../src/worker/github';
import {
  GITHUB_ORIGIN,
  GITHUB_REPO,
  HIDDEN_CANONICAL_URL,
  configFor,
  createMockFetch,
  jsonBody,
  makeBuild,
  makeRelease,
  makeState,
  must,
} from './helpers';

function rawReleases(count: number, offset = 0): Record<string, unknown>[] {
  return Array.from({ length: count }, (_, index) => ({
    tag_name: `dsh-v0.1.0-${offset + index}`,
    name: `release ${offset + index}`,
    prerelease: false,
    draft: false,
    published_at: '2026-12-23T13:50:08Z',
    created_at: '2026-12-23T13:40:00Z',
    html_url: `https://github.com/${GITHUB_REPO}/releases/tag/dsh-v0.1.0-${offset + index}`,
    assets: [],
  }));
}

describe('mapGithubRelease', () => {
  it('strips dsh-v for the version and maps every field', () => {
    const mapped = must(
      mapGithubRelease({
        tag_name: 'dsh-v0.4.0-alpha.1',
        name: 'Alpha',
        prerelease: true,
        draft: false,
        published_at: '2026-12-23T13:50:08Z',
        created_at: '2026-12-23T13:40:00Z',
        html_url: 'https://github.com/x/y/releases/tag/dsh-v0.4.0-alpha.1',
        assets: [{}, {}],
      }),
    );
    expect(mapped).toEqual({
      tag: 'dsh-v0.4.0-alpha.1',
      version: '0.4.0-alpha.1',
      name: 'Alpha',
      prerelease: true,
      draft: false,
      published_at: '2026-12-23T13:50:08Z',
      created_at: '2026-12-23T13:40:00Z',
      html_url: 'https://github.com/x/y/releases/tag/dsh-v0.4.0-alpha.1',
      assets_count: 2,
    });
  });

  it('keeps non-dsh tags as the version and tolerates missing fields', () => {
    const mapped = must(mapGithubRelease({ tag_name: 'nightly-2026-12-23', name: null }));
    expect(mapped.version).toBe('nightly-2026-12-23');
    expect(mapped.name).toBe('nightly-2026-12-23');
    expect(mapped.published_at).toBeNull();
    expect(mapped.created_at).toBeNull();
    expect(mapped.html_url).toBe('');
    expect(mapped.assets_count).toBe(0);
  });

  it('returns null for non-objects or entries without a tag_name', () => {
    expect(mapGithubRelease(null)).toBeNull();
    expect(mapGithubRelease('nope')).toBeNull();
    expect(mapGithubRelease({ name: 'no tag' })).toBeNull();
  });
});

describe('fetchGithubReleases', () => {
  it('paginates a full first page and stops after page 2 (max 2 pages)', async () => {
    const mock = createMockFetch((url) => {
      if (url.includes('page=2')) return jsonBody(rawReleases(100, 100));
      return jsonBody(rawReleases(100));
    });
    const result = await fetchGithubReleases(mock.fetch, configFor({ GITHUB_TOKEN: 'test-token' }));
    expect(result.ok).toBe(true);
    expect(result.releases).toHaveLength(200);
    expect(mock.calls).toHaveLength(2);
    expect(mock.calls[0]?.url).toBe(`${GITHUB_ORIGIN}/repos/${GITHUB_REPO}/releases?per_page=100`);
    expect(mock.calls[1]?.url).toBe(`${GITHUB_ORIGIN}/repos/${GITHUB_REPO}/releases?per_page=100&page=2`);
    expect(mock.calls[0]?.headers.accept).toBe('application/vnd.github+json');
    expect(mock.calls[0]?.headers['user-agent']).toBe('dsh-desktop-linux-tracker');
    expect(mock.calls[0]?.headers.authorization).toBe('Bearer test-token');
  });

  it('stops after a partial page and omits authorization without a token', async () => {
    const mock = createMockFetch(() => jsonBody(rawReleases(3)));
    const result = await fetchGithubReleases(mock.fetch, configFor());
    expect(result.ok).toBe(true);
    expect(result.releases).toHaveLength(3);
    expect(mock.calls).toHaveLength(1);
    expect(mock.calls[0]?.headers.authorization).toBeUndefined();
  });

  it('reports HTTP failures on either page without throwing', async () => {
    const page1Fail = createMockFetch(() => jsonBody({ message: 'boom' }, 500));
    expect(await fetchGithubReleases(page1Fail.fetch, configFor())).toEqual({
      ok: false,
      notModified: false,
      releases: [],
      etag: null,
      error: 'HTTP 500',
    });

    const page2Fail = createMockFetch((url) => (
      url.includes('page=2') ? jsonBody({ message: 'boom' }, 403) : jsonBody(rawReleases(100))
    ));
    const result = await fetchGithubReleases(page2Fail.fetch, configFor());
    expect(result).toEqual({ ok: false, notModified: false, releases: [], etag: null, error: 'HTTP 403' });
    expect(page2Fail.calls).toHaveLength(2);
  });

  it('captures ETag on 200 and omits If-None-Match without cached releases', async () => {
    const mock = createMockFetch(() => jsonBody(rawReleases(2), 200, { etag: '"gh-1"' }));
    const result = await fetchGithubReleases(mock.fetch, configFor());
    expect(result).toMatchObject({ ok: true, notModified: false, etag: '"gh-1"', error: null });
    expect(result.releases).toHaveLength(2);
    expect(mock.calls).toHaveLength(1);
    expect(mock.calls[0]?.headers['if-none-match']).toBeUndefined();
  });

  it('sends If-None-Match for cached releases and reports notModified on 304', async () => {
    const cached = {
      fetched_at: '2026-12-25T00:00:00.000Z',
      repo: GITHUB_REPO,
      releases: [makeRelease()],
      etag: '"gh-1"',
    };
    const mock = createMockFetch(() => new Response(null, { status: 304, headers: { etag: '"gh-1"' } }));
    const result = await fetchGithubReleases(mock.fetch, configFor(), cached);
    expect(mock.calls).toHaveLength(1);
    expect(mock.calls[0]?.headers['if-none-match']).toBe('"gh-1"');
    expect(result).toEqual({ ok: true, notModified: true, releases: [], etag: '"gh-1"', error: null });
  });

  it('treats an unexpected 304 without cached ETag as an HTTP failure', async () => {
    const mock = createMockFetch(() => new Response(null, { status: 304 }));
    expect(await fetchGithubReleases(mock.fetch, configFor())).toEqual({
      ok: false,
      notModified: false,
      releases: [],
      etag: null,
      error: 'HTTP 304',
    });
  });

  it('reports non-array JSON and network exceptions', async () => {
    const notArray = createMockFetch(() => jsonBody({ message: 'rate limited' }));
    expect((await fetchGithubReleases(notArray.fetch, configFor())).ok).toBe(false);

    const throwing = createMockFetch(() => {
      throw new Error('dns failure');
    });
    expect(await fetchGithubReleases(throwing.fetch, configFor())).toEqual({
      ok: false,
      notModified: false,
      releases: [],
      etag: null,
      error: 'dns failure',
    });
  });
});

describe('fetchGithubTags and mergeGithubTags', () => {
  it('returns an array for 200, null for non-200 and null for exceptions', async () => {
    const ok = createMockFetch(() => jsonBody([{ name: 'dsh-v0.3.0' }]));
    expect(await fetchGithubTags(ok.fetch, configFor())).toEqual([{ name: 'dsh-v0.3.0' }]);
    const missing = createMockFetch(() => jsonBody({ message: 'not found' }, 404));
    expect(await fetchGithubTags(missing.fetch, configFor())).toBeNull();
    const throwing = createMockFetch(() => {
      throw new Error('down');
    });
    expect(await fetchGithubTags(throwing.fetch, configFor())).toBeNull();
  });

  it('merges only new dsh-v tags as release-like entries', () => {
    const cfg = configFor();
    const releases = [makeRelease({ version: '0.4.0-alpha.1' }), makeRelease({ version: '0.3.0' })];
    const merged = mergeGithubTags(
      releases,
      [
        { name: 'dsh-v0.4.0-alpha.1' },
        { name: 'dsh-v0.3.0' },
        { name: 'dsh-v0.2.0-rc.1' },
        { name: 'dsh-v0.2.0-rc.1' },
        { name: 'v1.0.0' },
        { name: 42 },
        null,
      ],
      cfg,
    );
    expect(merged).toHaveLength(3);
    const added = must(merged[2]);
    expect(added).toMatchObject({
      tag: 'dsh-v0.2.0-rc.1',
      version: '0.2.0-rc.1',
      name: 'dsh-v0.2.0-rc.1',
      prerelease: false,
      draft: false,
      published_at: null,
      created_at: null,
      assets_count: 0,
    });
    expect(added.html_url).toContain(`${GITHUB_REPO}/releases/tag/`);
  });

  it('keeps only dsh-v tags and leaves the original list otherwise intact', () => {
    const releases = [makeRelease({ version: '0.3.0', tag: 'custom-tag' })];
    const merged = mergeGithubTags(releases, [{ name: 'v0.3.0' }, { name: 'nightly' }], configFor());
    expect(merged).toHaveLength(1);
    expect(must(merged[0]).tag).toBe('custom-tag');
  });
});

describe('issue/PR link extraction and search', () => {
  it('extracts only channel + version from canonical URLs and ignores other hosts', () => {
    const text = [
      `nightly: ${HIDDEN_CANONICAL_URL}`,
      'develop: https://download.deepseek.com/dsh-desk/bin/linux-x64/develop/deepseek-harness-0.4.0-alpha.1-linux-x86_64.AppImage',
      'evil: https://download.deepseek.com.evil.example/dsh-desk/bin/linux-x64/deepseek-harness-9.9.9-linux-x86_64.AppImage',
    ].join('\n');
    expect(extractIssueCandidates([text])).toEqual([
      { channel: 'nightly', version: '0.3.0-rc.4.20261218.27' },
      { channel: 'develop', version: '0.4.0-alpha.1' },
    ]);
  });

  it('queries the search endpoint once with encoded q and per_page=20', async () => {
    const mock = createMockFetch((url) => {
      if (!url.startsWith(`${GITHUB_ORIGIN}/search/issues?`)) return jsonBody({}, 404);
      return jsonBody({
        items: [
          { title: `Hint ${HIDDEN_CANONICAL_URL}`, body: 'body text' },
          { title: 'other', body: 'develop: https://download.deepseek.com/dsh-desk/bin/linux-x64/develop/deepseek-harness-0.4.0-alpha.1-linux-x86_64.AppImage' },
        ],
      });
    });
    const result = await fetchIssueSearch(mock.fetch, configFor());
    expect(result.ok).toBe(true);
    expect(result.candidates).toEqual([
      { channel: 'nightly', version: '0.3.0-rc.4.20261218.27' },
      { channel: 'develop', version: '0.4.0-alpha.1' },
    ]);
    expect(mock.calls).toHaveLength(1);
    const parsed = new URL(must(mock.calls[0]).url);
    expect(parsed.searchParams.get('q')).toBe('"download.deepseek.com/dsh-desk/bin/linux-x64"');
    expect(parsed.searchParams.get('per_page')).toBe('20');
    expect(must(mock.calls[0]).headers['user-agent']).toBe('dsh-desktop-linux-tracker');
  });

  it('is disabled when ISSUE_SEARCH=0 and non-fatal on failure', async () => {
    const mock = createMockFetch(() => {
      throw new Error('should not be called');
    });
    expect(await fetchIssueSearch(mock.fetch, configFor({ ISSUE_SEARCH: '0' }))).toEqual({ ok: true, candidates: [], error: null });
    expect(mock.calls).toHaveLength(0);

    const failing = createMockFetch(() => jsonBody({ message: 'boom' }, 422));
    const result = await fetchIssueSearch(failing.fetch, configFor());
    expect(result).toEqual({ ok: false, candidates: [], error: 'HTTP 422' });
  });
});

describe('release linking', () => {
  it('prefers an exact match over extension matches and picks the newest extension', () => {
    const base = makeRelease({ version: '0.3.0-rc.4', published_at: '2026-12-18T10:00:00Z' });
    const newerExtensionParent = makeRelease({ version: '0.3.0-rc.4.20261218', published_at: '2026-12-20T10:00:00Z' });
    const exact = makeRelease({ version: '0.3.0-rc.4.20261218.27', published_at: '2026-12-19T10:00:00Z' });
    const build = { version: '0.3.0-rc.4.20261218.27' };
    expect(findReleaseForBuild(build, [base, newerExtensionParent, exact])).toEqual({ release: exact, exact: true });
    expect(findReleaseForBuild(build, [base, newerExtensionParent])?.release.version).toBe('0.3.0-rc.4.20261218');
    expect(findReleaseForBuild(build, [base, newerExtensionParent])?.exact).toBe(false);
  });

  it('ignores non-dsh tags and returns null when nothing matches', () => {
    const nonDsh = makeRelease({ version: '0.3.0-rc.4', tag: 'v0.3.0-rc.4' });
    expect(findReleaseForBuild({ version: '0.3.0-rc.4' }, [nonDsh])).toBeNull();
    expect(findReleaseForBuild({ version: '9.9.9' }, [makeRelease({ version: '0.3.0-rc.4' })])).toBeNull();
  });

  it('links every build (exact or extension) and clears stale links', () => {
    const releases = [
      makeRelease({ version: '0.4.0-alpha.1', published_at: '2026-12-23T13:50:08Z' }),
      makeRelease({ version: '0.3.0-rc.4', published_at: '2026-12-18T10:00:00Z' }),
    ];
    const exactBuild = makeBuild({ channel: 'nightly', version: '0.4.0-alpha.1' });
    const datedBuild = makeBuild({ channel: 'nightly', version: '0.3.0-rc.4.20261218.27', feed_state: 'never-referenced' });
    const oldLink = makeBuild({ channel: 'develop', version: '0.1.0' });
    oldLink.github = { tag: 'dsh-v0.1.0', release_url: 'https://github.com/x', published_at: null, prerelease: false, exact: true };
    const state = makeState({ builds: [exactBuild, datedBuild, oldLink], github: { fetched_at: '2026-12-25T00:00:00.000Z', repo: GITHUB_REPO, releases } });
    linkBuildsToReleases(state);
    expect(exactBuild.github).toMatchObject({ tag: 'dsh-v0.4.0-alpha.1', exact: true });
    expect(datedBuild.github).toMatchObject({ tag: 'dsh-v0.3.0-rc.4', exact: false });
    expect(oldLink.github).toBeNull();
  });
});
