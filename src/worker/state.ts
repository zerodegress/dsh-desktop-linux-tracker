import { MAX_SYNC_HISTORY, TRACKED_CHANNELS } from '../shared/constants';
import type {
  BuildFeedState,
  BuildSource,
  BuildStatus,
  BuildVerification,
  Channel,
  FeedCache,
  FeedView,
  GithubLink,
  ProbeCacheEntry,
  StoredBuild,
  StoredGithub,
  StoredGithubRelease,
  SyncReport,
  TrackerState,
  TrackedChannel,
} from '../shared/types';
import type { Env, WorkerConfig } from './env';
import { filenameFromUrl } from './builds';
import { emptyFeedView } from './feeds';
import { isRecord } from './util';

export const STATE_KEY = 'state';

let memoryState: TrackerState | null = null;
let preferMemory = false;

export function resetMemoryState(): void {
  memoryState = null;
  preferMemory = false;
}

export function createEmptyState(cfg: WorkerConfig, nowIso: string): TrackerState {
  const feeds = {} as Record<TrackedChannel, FeedView>;
  for (const channel of TRACKED_CHANNELS) feeds[channel] = emptyFeedView(cfg, channel, nowIso);
  return {
    schema_version: 1,
    created_at: nowIso,
    updated_at: nowIso,
    feeds,
    builds: [],
    github: null,
    last_sync: null,
    feed_cache: {},
    probe_cache: {},
    sync_history: [],
  };
}

export function isTrackerStateLike(value: unknown): value is TrackerState {
  if (!isRecord(value) || value.schema_version !== 1) return false;
  return isRecord(value.feeds) && Array.isArray(value.builds) && isRecord(value.probe_cache) && Array.isArray(value.sync_history);
}

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === 'string';
}

function isNullableNumber(value: unknown): value is number | null {
  return value === null || (typeof value === 'number' && Number.isFinite(value));
}

function isFeedViewLike(value: unknown): value is FeedView {
  if (!isRecord(value)) return false;
  const channel = value.channel;
  return (
    typeof channel === 'string' &&
    (TRACKED_CHANNELS as readonly string[]).includes(channel) &&
    typeof value.url === 'string' &&
    (value.status === 'ok' || value.status === 'missing' || value.status === 'error') &&
    isNullableNumber(value.http_status) &&
    isNullableString(value.version) &&
    isNullableString(value.release_date) &&
    isNullableNumber(value.staging_percentage) &&
    typeof value.fetched_at === 'string' &&
    isNullableString(value.last_modified) &&
    isNullableString(value.etag) &&
    Array.isArray(value.files) &&
    isNullableString(value.error)
  );
}

const BUILD_SOURCES: readonly string[] = ['feed', 'github-tag', 'github-issue', 'seed', 'probe'];
const FEED_STATES: readonly string[] = ['current', 'stale', 'never-referenced'];
const BUILD_STATUSES: readonly string[] = ['available', 'missing', 'error', 'unknown'];

function normalizeGithubLink(value: unknown): GithubLink | null {
  if (!isRecord(value)) return null;
  if (typeof value.tag !== 'string' || typeof value.release_url !== 'string') return null;
  return {
    tag: value.tag,
    release_url: value.release_url,
    published_at: typeof value.published_at === 'string' ? value.published_at : null,
    prerelease: value.prerelease === true,
    exact: value.exact === true,
  };
}

function normalizeBuild(value: unknown, nowIso: string): StoredBuild | null {
  if (!isRecord(value)) return null;
  const channel: Channel | null = value.channel === 'nightly' || value.channel === 'develop' ? value.channel : null;
  if (channel === null) return null;
  if (typeof value.version !== 'string' || value.version === '') return null;
  if (typeof value.url !== 'string' || value.url === '') return null;
  const version = value.version;
  const url = value.url;
  const sources = Array.isArray(value.sources)
    ? value.sources.filter((source): source is BuildSource => typeof source === 'string' && BUILD_SOURCES.includes(source))
    : [];
  const feedState: BuildFeedState = typeof value.feed_state === 'string' && FEED_STATES.includes(value.feed_state)
    ? (value.feed_state as BuildFeedState)
    : 'stale';
  const rawVerification = isRecord(value.verification) ? value.verification : {};
  const status: BuildStatus = typeof rawVerification.status === 'string' && BUILD_STATUSES.includes(rawVerification.status)
    ? (rawVerification.status as BuildStatus)
    : 'unknown';
  const verification: BuildVerification = {
    status,
    http_status: typeof rawVerification.http_status === 'number' && Number.isFinite(rawVerification.http_status)
      ? rawVerification.http_status
      : null,
    checked_at: typeof rawVerification.checked_at === 'string' ? rawVerification.checked_at : null,
    last_modified: typeof rawVerification.last_modified === 'string' ? rawVerification.last_modified : null,
    etag: typeof rawVerification.etag === 'string' ? rawVerification.etag : null,
  };
  if (typeof rawVerification.error === 'string' || rawVerification.error === null) {
    verification.error = rawVerification.error;
  }
  const filename = typeof value.filename === 'string' && value.filename !== ''
    ? value.filename
    : filenameFromUrl(url) ?? `deepseek-harness-${version}-linux-x86_64.AppImage`;
  return {
    channel,
    version,
    filename,
    url,
    size: typeof value.size === 'number' && Number.isFinite(value.size) ? value.size : null,
    sha512: typeof value.sha512 === 'string' ? value.sha512 : null,
    release_date: typeof value.release_date === 'string' ? value.release_date : null,
    staging_percentage: typeof value.staging_percentage === 'number' && Number.isFinite(value.staging_percentage)
      ? value.staging_percentage
      : null,
    feed_state: feedState,
    sources,
    verification,
    first_seen_at: typeof value.first_seen_at === 'string' ? value.first_seen_at : nowIso,
    last_seen_at: typeof value.last_seen_at === 'string' ? value.last_seen_at : nowIso,
    feed_seen_at: typeof value.feed_seen_at === 'string' ? value.feed_seen_at : null,
    github: normalizeGithubLink(value.github),
  };
}

function normalizeGithub(value: unknown): StoredGithub | null {
  if (!isRecord(value)) return null;
  if (typeof value.fetched_at !== 'string' || typeof value.repo !== 'string' || !Array.isArray(value.releases)) return null;
  const releases: StoredGithubRelease[] = [];
  for (const item of value.releases) {
    if (!isRecord(item)) continue;
    if (typeof item.tag !== 'string' || typeof item.version !== 'string' || typeof item.html_url !== 'string') continue;
    releases.push({
      tag: item.tag,
      version: item.version,
      name: typeof item.name === 'string' ? item.name : item.tag,
      prerelease: item.prerelease === true,
      draft: item.draft === true,
      published_at: typeof item.published_at === 'string' ? item.published_at : null,
      created_at: typeof item.created_at === 'string' ? item.created_at : null,
      html_url: item.html_url,
      assets_count: typeof item.assets_count === 'number' && Number.isFinite(item.assets_count) ? item.assets_count : 0,
    });
  }
  const github: StoredGithub = { fetched_at: value.fetched_at, repo: value.repo, releases };
  if (typeof value.etag === 'string') github.etag = value.etag;
  else if (value.etag === null) github.etag = null;
  return github;
}

function normalizeFeedCache(value: unknown): Partial<Record<TrackedChannel, FeedCache>> {
  const cache: Partial<Record<TrackedChannel, FeedCache>> = {};
  if (!isRecord(value)) return cache;
  for (const channel of TRACKED_CHANNELS) {
    const entry = value[channel];
    if (!isRecord(entry) || typeof entry.raw !== 'string') continue;
    cache[channel] = {
      raw: entry.raw,
      path: isNullableString(entry.path) ? entry.path : null,
      sha512_top: isNullableString(entry.sha512_top) ? entry.sha512_top : null,
    };
  }
  return cache;
}

function normalizeProbeCache(value: unknown): Record<string, ProbeCacheEntry> {
  const cache: Record<string, ProbeCacheEntry> = {};
  if (!isRecord(value)) return cache;
  for (const [key, entry] of Object.entries(value)) {
    if (!isRecord(entry)) continue;
    if (!(entry.http_status === null || typeof entry.http_status === 'number')) continue;
    if (typeof entry.at !== 'string') continue;
    cache[key] = { http_status: entry.http_status, at: entry.at };
  }
  return cache;
}

export function normalizeState(raw: TrackerState, cfg: WorkerConfig, nowIso: string): TrackerState {
  const feeds = {} as Record<TrackedChannel, FeedView>;
  const rawFeeds = raw.feeds as unknown as Record<string, unknown>;
  for (const channel of TRACKED_CHANNELS) {
    const existing = rawFeeds[channel];
    feeds[channel] = isFeedViewLike(existing) && existing.channel === channel ? existing : emptyFeedView(cfg, channel, nowIso);
  }
  const builds: StoredBuild[] = [];
  for (const item of raw.builds as unknown[]) {
    const build = normalizeBuild(item, nowIso);
    if (build !== null) builds.push(build);
  }
  const historyRaw = raw.sync_history as unknown[];
  const syncHistory = historyRaw.filter((item): item is SyncReport => isRecord(item)).slice(-MAX_SYNC_HISTORY);
  return {
    schema_version: 1,
    created_at: typeof raw.created_at === 'string' ? raw.created_at : nowIso,
    updated_at: typeof raw.updated_at === 'string' ? raw.updated_at : nowIso,
    feeds,
    builds,
    github: normalizeGithub(raw.github),
    last_sync: isRecord(raw.last_sync) ? (raw.last_sync as unknown as SyncReport) : null,
    feed_cache: normalizeFeedCache(raw.feed_cache),
    probe_cache: normalizeProbeCache(raw.probe_cache),
    sync_history: syncHistory,
  };
}

async function readKvState(env: Env): Promise<unknown> {
  if (!env.TRACKER_KV) return null;
  try {
    const raw = await env.TRACKER_KV.get(STATE_KEY, 'json');
    if (typeof raw === 'string') {
      try {
        return JSON.parse(raw) as unknown;
      } catch {
        return null;
      }
    }
    return raw;
  } catch {
    return null;
  }
}

export interface LoadedState {
  state: TrackerState | null;
  source: 'kv' | 'memory';
}

export async function loadState(env: Env, cfg: WorkerConfig, nowIso: string): Promise<LoadedState> {
  if (env.TRACKER_KV && !preferMemory) {
    const raw = await readKvState(env);
    if (isTrackerStateLike(raw)) return { state: normalizeState(raw, cfg, nowIso), source: 'kv' };
  }
  if (memoryState !== null) return { state: normalizeState(memoryState, cfg, nowIso), source: 'memory' };
  if (env.TRACKER_KV && preferMemory) {
    const raw = await readKvState(env);
    if (isTrackerStateLike(raw)) return { state: normalizeState(raw, cfg, nowIso), source: 'kv' };
  }
  return { state: null, source: 'memory' };
}

export async function saveState(env: Env, state: TrackerState): Promise<boolean> {
  memoryState = state;
  if (!env.TRACKER_KV) return false;
  try {
    await env.TRACKER_KV.put(STATE_KEY, JSON.stringify(state));
    preferMemory = false;
    return true;
  } catch {
    preferMemory = true;
    return false;
  }
}
