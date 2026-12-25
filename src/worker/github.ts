import { APPIMAGE_URL_PATTERN } from '../shared/constants';
import type { Channel, StoredBuild, StoredGithub, StoredGithubRelease, TrackerState } from '../shared/types';
import type { FetchLike, WorkerConfig } from './env';
import { GITHUB_USER_AGENT } from './env';
import { errorMessage, isRecord, parseTimeMs } from './util';

const RELEASES_PER_PAGE = 100;
const MAX_RELEASE_PAGES = 2;
const DSH_TAG_PREFIX = 'dsh-v';

function githubHeaders(cfg: WorkerConfig): Record<string, string> {
  const headers: Record<string, string> = {
    accept: 'application/vnd.github+json',
    'user-agent': GITHUB_USER_AGENT,
  };
  if (cfg.githubToken !== null) headers.authorization = `Bearer ${cfg.githubToken}`;
  return headers;
}

export function mapGithubRelease(item: unknown): StoredGithubRelease | null {
  if (!isRecord(item)) return null;
  const tag = typeof item.tag_name === 'string' ? item.tag_name.trim() : '';
  if (tag === '') return null;
  const version = tag.startsWith(DSH_TAG_PREFIX) ? tag.slice(DSH_TAG_PREFIX.length) : tag;
  return {
    tag,
    version,
    name: typeof item.name === 'string' ? item.name : tag,
    prerelease: item.prerelease === true,
    draft: item.draft === true,
    published_at: typeof item.published_at === 'string' ? item.published_at : null,
    created_at: typeof item.created_at === 'string' ? item.created_at : null,
    html_url: typeof item.html_url === 'string' ? item.html_url : '',
    assets_count: Array.isArray(item.assets) ? item.assets.length : 0,
  };
}

export interface GithubFetchResult {
  ok: boolean;
  notModified: boolean;
  releases: StoredGithubRelease[];
  etag: string | null;
  error: string | null;
}

function githubFailure(error: string): GithubFetchResult {
  return { ok: false, notModified: false, releases: [], etag: null, error };
}

export async function fetchGithubReleases(
  fetchFn: FetchLike,
  cfg: WorkerConfig,
  cached: StoredGithub | null = null,
): Promise<GithubFetchResult> {
  const releases: StoredGithubRelease[] = [];
  const cachedEtag = cached !== null && typeof cached.etag === 'string' && cached.etag !== '' && cached.releases.length > 0
    ? cached.etag
    : null;
  let etag: string | null = null;
  for (let page = 1; page <= MAX_RELEASE_PAGES; page += 1) {
    const query = page === 1 ? '?per_page=100' : `?per_page=100&page=${page}`;
    const url = `${cfg.githubApiOrigin}/repos/${cfg.githubRepo}/releases${query}`;
    const headers = githubHeaders(cfg);
    if (page === 1 && cachedEtag !== null) headers['if-none-match'] = cachedEtag;
    let response: Response;
    try {
      response = await fetchFn(url, { headers });
    } catch (error) {
      return githubFailure(errorMessage(error));
    }
    if (page === 1 && cachedEtag !== null && response.status === 304) {
      return {
        ok: true,
        notModified: true,
        releases: [],
        etag: response.headers.get('etag') ?? cachedEtag,
        error: null,
      };
    }
    if (response.status !== 200) return githubFailure(`HTTP ${response.status}`);
    if (page === 1) etag = response.headers.get('etag');
    let data: unknown;
    try {
      data = await response.json();
    } catch (error) {
      return githubFailure(`invalid releases JSON: ${errorMessage(error)}`);
    }
    if (!Array.isArray(data)) return githubFailure('GitHub releases response is not an array');
    for (const item of data) {
      const mapped = mapGithubRelease(item);
      if (mapped !== null) releases.push(mapped);
    }
    if (data.length < RELEASES_PER_PAGE) break;
  }
  return { ok: true, notModified: false, releases, etag, error: null };
}

export async function fetchGithubTags(fetchFn: FetchLike, cfg: WorkerConfig): Promise<unknown[] | null> {
  try {
    const response = await fetchFn(`${cfg.githubApiOrigin}/repos/${cfg.githubRepo}/tags?per_page=100`, {
      headers: githubHeaders(cfg),
    });
    if (response.status !== 200) return null;
    const data: unknown = await response.json();
    return Array.isArray(data) ? data : null;
  } catch {
    return null;
  }
}

export function mergeGithubTags(
  releases: readonly StoredGithubRelease[],
  tags: readonly unknown[],
  cfg: WorkerConfig,
): StoredGithubRelease[] {
  const merged = [...releases];
  const knownTags = new Set(merged.map((release) => release.tag));
  const knownVersions = new Set(merged.filter((release) => release.tag.startsWith(DSH_TAG_PREFIX)).map((release) => release.version));
  for (const item of tags) {
    if (!isRecord(item)) continue;
    const name = typeof item.name === 'string' ? item.name.trim() : '';
    if (!name.startsWith(DSH_TAG_PREFIX)) continue;
    if (knownTags.has(name)) continue;
    const version = name.slice(DSH_TAG_PREFIX.length);
    if (version === '' || knownVersions.has(version)) continue;
    knownTags.add(name);
    knownVersions.add(version);
    merged.push({
      tag: name,
      version,
      name,
      prerelease: false,
      draft: false,
      published_at: null,
      created_at: null,
      html_url: `https://github.com/${cfg.githubRepo}/releases/tag/${encodeURIComponent(name)}`,
      assets_count: 0,
    });
  }
  return merged;
}

export interface IssueCandidate {
  channel: Channel;
  version: string;
}

export interface IssueSearchResult {
  ok: boolean;
  candidates: IssueCandidate[];
  error: string | null;
}

export function extractIssueCandidates(texts: readonly string[]): IssueCandidate[] {
  const candidates: IssueCandidate[] = [];
  for (const text of texts) {
    const pattern = new RegExp(APPIMAGE_URL_PATTERN.source, 'g');
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(text)) !== null) {
      const version = match[2];
      if (typeof version !== 'string' || version === '') continue;
      const channel: Channel = match[1] === 'develop/' ? 'develop' : 'nightly';
      candidates.push({ channel, version });
    }
  }
  return candidates;
}

export async function fetchIssueSearch(fetchFn: FetchLike, cfg: WorkerConfig): Promise<IssueSearchResult> {
  if (!cfg.issueSearch) return { ok: true, candidates: [], error: null };
  const url = `${cfg.githubApiOrigin}/search/issues?q=${encodeURIComponent(cfg.githubSearchQuery)}&per_page=20`;
  let response: Response;
  try {
    response = await fetchFn(url, { headers: githubHeaders(cfg) });
  } catch (error) {
    return { ok: false, candidates: [], error: errorMessage(error) };
  }
  if (response.status !== 200) return { ok: false, candidates: [], error: `HTTP ${response.status}` };
  let data: unknown;
  try {
    data = await response.json();
  } catch (error) {
    return { ok: false, candidates: [], error: `invalid search JSON: ${errorMessage(error)}` };
  }
  if (!isRecord(data) || !Array.isArray(data.items)) {
    return { ok: false, candidates: [], error: 'GitHub search response has no items' };
  }
  const texts: string[] = [];
  for (const item of data.items) {
    if (!isRecord(item)) continue;
    const title = typeof item.title === 'string' ? item.title : '';
    const body = typeof item.body === 'string' ? item.body : '';
    texts.push(`${title}\n${body}`);
  }
  return { ok: true, candidates: extractIssueCandidates(texts), error: null };
}

export function releaseSortTimeMs(release: StoredGithubRelease): number {
  return parseTimeMs(release.published_at) ?? parseTimeMs(release.created_at) ?? Number.NEGATIVE_INFINITY;
}

export interface ReleaseMatch {
  release: StoredGithubRelease;
  exact: boolean;
}

export function findReleaseForBuild(
  build: Pick<StoredBuild, 'version'>,
  releases: readonly StoredGithubRelease[],
): ReleaseMatch | null {
  let best: StoredGithubRelease | null = null;
  let bestExact = false;
  let bestMs = Number.NEGATIVE_INFINITY;
  for (const release of releases) {
    if (!release.tag.startsWith(DSH_TAG_PREFIX)) continue;
    const exact = build.version === release.version;
    const extension = release.version !== '' && build.version.startsWith(`${release.version}.`);
    if (!exact && !extension) continue;
    const ms = releaseSortTimeMs(release);
    if (best === null || (exact && !bestExact) || (exact === bestExact && ms > bestMs)) {
      best = release;
      bestExact = exact;
      bestMs = ms;
    }
  }
  return best === null ? null : { release: best, exact: bestExact };
}

export function linkBuildsToReleases(state: TrackerState): void {
  const releases = state.github?.releases ?? [];
  for (const build of state.builds) {
    const match = findReleaseForBuild(build, releases);
    build.github = match === null
      ? null
      : {
          tag: match.release.tag,
          release_url: match.release.html_url,
          published_at: match.release.published_at,
          prerelease: match.release.prerelease,
          exact: match.exact,
        };
  }
}
