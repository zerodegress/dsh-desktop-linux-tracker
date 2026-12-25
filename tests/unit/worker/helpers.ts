import { API_PREFIX, SEED_BUILDS, cdnAppImageUrl } from '../../../src/shared/constants';
import type {
  BuildSource,
  Channel,
  FeedCache,
  FeedView,
  ProbeCacheEntry,
  StoredBuild,
  StoredGithub,
  StoredGithubRelease,
  SyncReport,
  TrackerState,
  TrackedChannel,
} from '../../../src/shared/types';
import { resolveConfig, type Env, type FetchLike, type KVStore, type WorkerConfig, type WorkerContext } from '../../../src/worker/env';
import { emptyFeedView } from '../../../src/worker/feeds';
import { createEmptyState } from '../../../src/worker/state';

export const NOW_ISO = '2026-12-25T00:00:00.000Z';
export const NOW = new Date(NOW_ISO);
export const CDN_BASE = 'https://download.deepseek.com/dsh-desk';
export const GITHUB_ORIGIN = 'https://api.github.com';
export const GITHUB_REPO = 'deepseek-ai/deepseek-harness';
export const TRACKER_ORIGIN = 'https://tracker.example';
export const FEED_VERSION = '0.4.0-alpha.1';
export const HIDDEN_VERSION = SEED_BUILDS[0]?.version ?? '0.3.0-rc.4.20261218.27';
export const HIDDEN_CANONICAL_URL =
  'https://download.deepseek.com/dsh-desk/bin/linux-x64/deepseek-harness-0.3.0-rc.4.20261218.27-linux-x86_64.AppImage';

export function appImageUrl(version: string, channel: Channel, base: string = CDN_BASE): string {
  return cdnAppImageUrl(base, channel, version);
}

export function apiPath(suffix: string): string {
  return `${API_PREFIX}${suffix}`;
}

export function must<T>(value: T | null | undefined, label = 'value'): T {
  if (value === null || value === undefined) throw new Error(`missing ${label}`);
  return value;
}

export interface FakeKv extends KVStore {
  store: Map<string, string>;
  failGet: boolean;
  failPut: boolean;
  writes: number;
}

export class MemoryKv implements KVStore {
  store = new Map<string, string>();
  failGet = false;
  failPut = false;
  writes = 0;

  constructor(initialState?: unknown) {
    if (initialState !== undefined) this.store.set('state', JSON.stringify(initialState));
  }

  async get(key: string, type: 'json'): Promise<unknown> {
    if (this.failGet) throw new Error('kv get failed');
    const raw = this.store.get(key);
    if (raw === undefined) return null;
    if (type === 'json') {
      try {
        return JSON.parse(raw) as unknown;
      } catch {
        return null;
      }
    }
    return raw;
  }

  async put(key: string, value: string): Promise<void> {
    if (this.failPut) throw new Error('kv put failed');
    this.writes += 1;
    this.store.set(key, value);
  }
}

export interface FakeContext {
  ctx: WorkerContext;
  pending: Promise<unknown>[];
  settle: () => Promise<void>;
}

export function createCtx(): FakeContext {
  const pending: Promise<unknown>[] = [];
  const ctx: WorkerContext = {
    waitUntil(promise) {
      pending.push(Promise.resolve(promise));
    },
  };
  const settle = async (): Promise<void> => {
    while (pending.length > 0) {
      const batch = pending.splice(0);
      await Promise.allSettled(batch);
    }
  };
  return { ctx, pending, settle };
}

export interface FetchCall {
  url: string;
  method: string;
  headers: Record<string, string>;
}

export type MockResponder = (url: string, init: RequestInit | undefined) => Response | Promise<Response>;

export interface MockFetch {
  fetch: FetchLike;
  calls: FetchCall[];
  countByMethod: (method: string) => number;
  urls: (method?: string) => string[];
}

function inputUrl(input: string | URL | Request): string {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.href;
  return input.url;
}

function recordHeaders(headers: HeadersInit | undefined): Record<string, string> {
  const recorded: Record<string, string> = {};
  if (headers === undefined) return recorded;
  new Headers(headers).forEach((value, key) => {
    recorded[key.toLowerCase()] = value;
  });
  return recorded;
}

export function createMockFetch(responder: MockResponder): MockFetch {
  const calls: FetchCall[] = [];
  const fetch: FetchLike = async (input, init) => {
    const url = inputUrl(input);
    const method = (init?.method ?? 'GET').toUpperCase();
    calls.push({ url, method, headers: recordHeaders(init?.headers) });
    return responder(url, init);
  };
  return {
    fetch,
    calls,
    countByMethod: (method) => calls.filter((call) => call.method === method.toUpperCase()).length,
    urls: (method) => calls.filter((call) => method === undefined || call.method === method.toUpperCase()).map((call) => call.url),
  };
}

export function jsonBody(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

export function headOnly(status: number, headers: Record<string, string> = {}): Response {
  return new Response(null, { status, headers });
}

export function baseEnv(kv?: MemoryKv, overrides: Partial<Env> = {}): Env {
  return {
    ...(kv === undefined ? {} : { TRACKER_KV: kv }),
    CDN_BASE_URL: CDN_BASE,
    GITHUB_API_ORIGIN: GITHUB_ORIGIN,
    GITHUB_REPO,
    PROBE_BUDGET: '20',
    RELEASE_MIN_DATE: '2026-12-15T00:00:00.000Z',
    ISSUE_SEARCH: '1',
    ...overrides,
  };
}

export function configFor(overrides: Partial<Env> = {}): WorkerConfig {
  return resolveConfig(baseEnv(undefined, overrides));
}

export function makeRequest(path: string, init: RequestInit = {}, origin = TRACKER_ORIGIN): Request {
  return new Request(`${origin}${path}`, init);
}

export async function readJson<T>(response: Response): Promise<T> {
  const data: unknown = await response.json();
  return data as T;
}

export function makeFeedView(channel: TrackedChannel, overrides: Partial<FeedView> = {}): FeedView {
  return { ...emptyFeedView(configFor(), channel, NOW_ISO), ...overrides };
}

export function releaseToJson(release: StoredGithubRelease): Record<string, unknown> {
  return {
    tag_name: release.tag,
    name: release.name,
    prerelease: release.prerelease,
    draft: release.draft,
    published_at: release.published_at,
    created_at: release.created_at,
    html_url: release.html_url,
    assets: Array.from({ length: release.assets_count }, (_, index) => ({ id: index })),
  };
}

export function makeRelease(overrides: Partial<StoredGithubRelease> = {}): StoredGithubRelease {
  const version = overrides.version ?? FEED_VERSION;
  const tag = overrides.tag ?? `dsh-v${version}`;
  return {
    tag,
    version,
    name: overrides.name ?? tag,
    prerelease: overrides.prerelease ?? false,
    draft: overrides.draft ?? false,
    published_at: overrides.published_at === undefined ? '2026-12-23T13:50:08Z' : overrides.published_at,
    created_at: overrides.created_at === undefined ? '2026-12-23T13:40:00Z' : overrides.created_at,
    html_url: overrides.html_url ?? `https://github.com/${GITHUB_REPO}/releases/tag/${tag}`,
    assets_count: overrides.assets_count ?? 0,
  };
}

export function defaultReleases(): StoredGithubRelease[] {
  return [
    makeRelease({ version: FEED_VERSION, published_at: '2026-12-23T13:50:08Z' }),
    makeRelease({ version: '0.3.0-rc.5', published_at: '2026-12-22T10:00:00Z' }),
    makeRelease({ version: HIDDEN_VERSION, published_at: '2026-12-19T10:00:00Z', prerelease: true }),
    makeRelease({ version: '0.3.0-rc.4', published_at: '2026-12-18T10:00:00Z', prerelease: true }),
    makeRelease({ version: '0.3.0-rc.3', published_at: '2026-12-16T10:00:00Z', prerelease: true }),
    makeRelease({ version: '0.2.0-beta.1', published_at: '2026-12-10T10:00:00Z', prerelease: true }),
  ];
}

export function makeBuild(input: Partial<StoredBuild> & { channel: Channel; version: string }): StoredBuild {
  const feedState = input.feed_state ?? 'current';
  const defaultSources: BuildSource[] = feedState === 'never-referenced' ? ['seed'] : ['feed'];
  return {
    channel: input.channel,
    version: input.version,
    filename: input.filename ?? `deepseek-harness-${input.version}-linux-x86_64.AppImage`,
    url: input.url ?? appImageUrl(input.version, input.channel),
    size: input.size === undefined ? 411320769 : input.size,
    sha512: input.sha512 === undefined ? 'sha512-value' : input.sha512,
    release_date: input.release_date === undefined ? null : input.release_date,
    staging_percentage: input.staging_percentage === undefined ? null : input.staging_percentage,
    feed_state: feedState,
    sources: input.sources === undefined ? defaultSources : [...input.sources],
    verification: input.verification ?? {
      status: 'available',
      http_status: 200,
      checked_at: NOW_ISO,
      last_modified: '2026-12-23T13:24:42.988Z',
      etag: '"appimage-etag"',
      error: null,
    },
    first_seen_at: input.first_seen_at ?? NOW_ISO,
    last_seen_at: input.last_seen_at ?? NOW_ISO,
    feed_seen_at: input.feed_seen_at === undefined ? (feedState === 'never-referenced' ? null : NOW_ISO) : input.feed_seen_at,
    github: input.github ?? null,
  };
}

export interface StateOptions {
  builds?: StoredBuild[];
  github?: StoredGithub | null;
  feeds?: Partial<Record<TrackedChannel, FeedView>>;
  feed_cache?: Partial<Record<TrackedChannel, FeedCache>>;
  updated_at?: string;
  created_at?: string;
  probe_cache?: Record<string, ProbeCacheEntry>;
  sync_history?: SyncReport[];
  last_sync?: SyncReport | null;
}

export function makeState(options: StateOptions = {}): TrackerState {
  const empty = createEmptyState(configFor(), NOW_ISO);
  const feeds = { ...empty.feeds };
  const channels: readonly TrackedChannel[] = ['nightly', 'develop', 'stable'];
  for (const channel of channels) {
    const override = options.feeds?.[channel];
    if (override !== undefined) feeds[channel] = override;
  }
  return {
    ...empty,
    feeds,
    feed_cache: options.feed_cache ?? {},
    builds: options.builds ?? [],
    github: options.github ?? null,
    probe_cache: options.probe_cache ?? {},
    sync_history: options.sync_history ?? [],
    last_sync: options.last_sync ?? null,
    created_at: options.created_at ?? NOW_ISO,
    updated_at: options.updated_at ?? NOW_ISO,
  };
}

export interface FeedYamlOptions {
  version?: string;
  channel?: Channel;
  filename?: string;
  url?: string | null;
  size?: number | null;
  sha512?: string | null;
  topSha512?: string | null;
  releaseDate?: string | null;
  stagingPercentage?: number | string | null;
  path?: string | null;
  description?: string;
}

export function buildFeedYaml(options: FeedYamlOptions = {}): string {
  const version = options.version ?? FEED_VERSION;
  const channel = options.channel ?? 'nightly';
  const filename = options.filename ?? `deepseek-harness-${version}-linux-x86_64.AppImage`;
  const binDir = channel === 'develop' ? 'bin/linux-x64/develop' : 'bin/linux-x64';
  const url = options.url === undefined ? `${CDN_BASE}/${binDir}/${filename}` : options.url;
  const lines: string[] = [`version: ${version}`];
  if (options.description !== undefined) {
    lines.push('description: >');
    for (const part of options.description.split('\n')) lines.push(`  ${part}`);
  }
  const sha512 = options.sha512 === undefined ? 'file-sha512' : options.sha512;
  const size = options.size === undefined ? 411320769 : options.size;
  if (url === null) {
    lines.push('files: []');
  } else {
    lines.push('files:');
    lines.push(`  - url: ${url}`);
    if (sha512 !== null) lines.push(`    sha512: ${sha512}`);
    if (size !== null) lines.push(`    size: ${size}`);
  }
  if (options.path !== undefined && options.path !== null) lines.push(`path: ${options.path}`);
  if (options.topSha512 !== undefined && options.topSha512 !== null) lines.push(`sha512: ${options.topSha512}`);
  const releaseDate = options.releaseDate === undefined ? '2026-12-23T13:24:42.988Z' : options.releaseDate;
  if (releaseDate !== null) lines.push(`releaseDate: ${releaseDate}`);
  const staging = options.stagingPercentage === undefined ? 100 : options.stagingPercentage;
  if (staging !== null) lines.push(`stagingPercentage: ${staging}`);
  return lines.join('\n');
}

export interface UpstreamOptions {
  nightlyVersion: string;
  developVersion: string;
  allHeads404: boolean;
  includeDefaultAvailable: boolean;
  availableUrls: string[];
  headStatusByUrl: Record<string, number>;
  releases: StoredGithubRelease[];
  rawReleasesPage1: unknown[] | null;
  rawReleasesPage2: unknown[] | null;
  tags: unknown[] | null;
  tagStatus: number;
  searchItems: { title?: string; body?: string }[];
  searchStatus: number;
  githubStatus: number;
  nightlyFeedStatus: number;
  developFeedStatus: number;
  stableFeedStatus: number;
  nightlyYaml: string | null;
  developYaml: string | null;
  feedLastModified: string;
  feedEtag: string;
  appImageLastModified: string;
  appImageEtag: string;
  appImageContentLength: string;
}

export interface UpstreamMock extends MockFetch {
  options: UpstreamOptions;
}

function etagForValue(value: unknown): string {
  const body = JSON.stringify(value);
  let hash = 5381;
  for (let index = 0; index < body.length; index += 1) hash = ((hash * 33) ^ body.charCodeAt(index)) >>> 0;
  return `"mock-${hash.toString(16)}"`;
}

function jsonBodyWithEtag(value: unknown, etag: string): Response {
  return new Response(JSON.stringify(value), {
    status: 200,
    headers: { 'content-type': 'application/json', etag },
  });
}

export function createUpstreamMock(overrides: Partial<UpstreamOptions> = {}): UpstreamMock {
  const options: UpstreamOptions = {
    nightlyVersion: FEED_VERSION,
    developVersion: FEED_VERSION,
    allHeads404: false,
    includeDefaultAvailable: true,
    availableUrls: [],
    headStatusByUrl: {},
    releases: defaultReleases(),
    rawReleasesPage1: null,
    rawReleasesPage2: null,
    tags: [],
    tagStatus: 200,
    searchItems: [{ title: 'Found a dated build', body: `Try ${HIDDEN_CANONICAL_URL} for testing.` }],
    searchStatus: 200,
    githubStatus: 200,
    nightlyFeedStatus: 200,
    developFeedStatus: 200,
    stableFeedStatus: 404,
    nightlyYaml: null,
    developYaml: null,
    feedLastModified: 'Wed, 23 Dec 2026 13:24:42 GMT',
    feedEtag: '"feed-etag"',
    appImageLastModified: 'Wed, 23 Dec 2026 13:24:42 GMT',
    appImageEtag: '"appimage-etag"',
    appImageContentLength: '411320769',
    ...overrides,
  };

  const availableSet = (): Set<string> => {
    const set = new Set<string>();
    if (options.includeDefaultAvailable) {
      set.add(cdnAppImageUrl(CDN_BASE, 'nightly', options.nightlyVersion));
      set.add(cdnAppImageUrl(CDN_BASE, 'develop', options.developVersion));
      set.add(cdnAppImageUrl(CDN_BASE, 'nightly', HIDDEN_VERSION));
    }
    for (const url of options.availableUrls) set.add(url);
    return set;
  };

  const releasesPage1 = (): unknown[] =>
    options.rawReleasesPage1 === null ? options.releases.map(releaseToJson) : options.rawReleasesPage1;

  const responder: MockResponder = (url, init) => {
    const method = (init?.method ?? 'GET').toUpperCase();
    if (method === 'HEAD') {
      const forced = options.headStatusByUrl[url];
      const status = forced ?? (options.allHeads404 ? 404 : availableSet().has(url) ? 200 : 404);
      if (status === 200) {
        return headOnly(200, {
          'content-length': options.appImageContentLength,
          'last-modified': options.appImageLastModified,
          etag: options.appImageEtag,
        });
      }
      return headOnly(status);
    }

    if (url.endsWith('/feeds/linux-x64/nightly-linux.yml')) {
      return feedResponse(options.nightlyFeedStatus, options.nightlyYaml ?? buildFeedYaml({ version: options.nightlyVersion, channel: 'nightly' }), options);
    }
    if (url.endsWith('/feeds/linux-x64/develop-linux.yml')) {
      return feedResponse(options.developFeedStatus, options.developYaml ?? buildFeedYaml({ version: options.developVersion, channel: 'develop' }), options);
    }
    if (url.endsWith('/feeds/linux-x64/stable-linux.yml')) {
      return feedResponse(options.stableFeedStatus, buildFeedYaml({ version: '1.0.0', channel: 'nightly' }), options);
    }

    if (url === `${GITHUB_ORIGIN}/repos/${GITHUB_REPO}/releases?per_page=100`) {
      if (options.githubStatus !== 200) return jsonBody({ message: 'error' }, options.githubStatus);
      const body = releasesPage1();
      const etag = etagForValue(body);
      if (new Headers(init?.headers).get('if-none-match') === etag) {
        return new Response(null, { status: 304, headers: { etag } });
      }
      return jsonBodyWithEtag(body, etag);
    }
    if (url === `${GITHUB_ORIGIN}/repos/${GITHUB_REPO}/releases?per_page=100&page=2`) {
      if (options.githubStatus !== 200) return jsonBody({ message: 'error' }, options.githubStatus);
      return jsonBody(options.rawReleasesPage2 ?? []);
    }
    if (url === `${GITHUB_ORIGIN}/repos/${GITHUB_REPO}/tags?per_page=100`) {
      if (options.tagStatus !== 200 || options.tags === null) return jsonBody({ message: 'no tags' }, options.tagStatus === 200 ? 404 : options.tagStatus);
      return jsonBody(options.tags);
    }
    if (url.startsWith(`${GITHUB_ORIGIN}/search/issues?q=`)) {
      if (options.searchStatus !== 200) return jsonBody({ message: 'search failed' }, options.searchStatus);
      return jsonBody({ total_count: options.searchItems.length, items: options.searchItems });
    }

    if (url.startsWith(`${CDN_BASE}/`) || url.includes('/dsh-desk/bin/')) {
      const status = options.headStatusByUrl[url] ?? (options.allHeads404 ? 404 : availableSet().has(url) ? 200 : 404);
      return new Response(status === 200 ? 'appimage-bytes' : 'not found', { status });
    }
    return jsonBody({ message: 'not found' }, 404);
  };

  const mock = createMockFetch(responder);
  return { ...mock, options };
}

function feedResponse(status: number, yaml: string, options: UpstreamOptions): Response {
  if (status !== 200) return new Response('', { status });
  return new Response(yaml, {
    status: 200,
    headers: { 'content-type': 'application/yaml', 'last-modified': options.feedLastModified, etag: options.feedEtag },
  });
}
