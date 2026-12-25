/** Domain and persisted-state types shared by the worker and tests. */

export type Channel = 'nightly' | 'develop';
export type TrackedChannel = Channel | 'stable';
export type ChannelInput = Channel | 'dev';

/** Feed fetch result. */
export type FeedStatus = 'ok' | 'missing' | 'error';

/** HEAD verification of an AppImage URL. */
export type BuildStatus = 'available' | 'missing' | 'error' | 'unknown';

/** How a build relates to the current channel feed. */
export type BuildFeedState = 'current' | 'stale' | 'never-referenced';

/** Where a build was discovered. */
export type BuildSource = 'feed' | 'github-tag' | 'github-issue' | 'seed' | 'probe';

export interface FeedFile {
  url: string;
  sha512: string | null;
  size: number | null;
}

/** API-ready feed view; also the stored feed snapshot shape. */
export interface FeedView {
  channel: TrackedChannel;
  url: string;
  status: FeedStatus;
  http_status: number | null;
  version: string | null;
  release_date: string | null;
  staging_percentage: number | null;
  fetched_at: string;
  last_modified: string | null;
  etag: string | null;
  files: FeedFile[];
  error: string | null;
}

/** Cached raw feed response and parse metadata used to skip unchanged YAML parsing. */
export interface FeedCache {
  raw: string;
  path: string | null;
  sha512_top: string | null;
}

export interface BuildVerification {
  status: BuildStatus;
  http_status: number | null;
  checked_at: string | null;
  last_modified: string | null;
  etag: string | null;
  error?: string | null;
}

export interface GithubLink {
  tag: string;
  release_url: string;
  published_at: string | null;
  prerelease: boolean;
  /** True when the build version equals the release version (not a dated extension). */
  exact: boolean;
}

/** Persisted build record (KV state). */
export interface StoredBuild {
  channel: Channel;
  version: string;
  filename: string;
  url: string;
  size: number | null;
  sha512: string | null;
  release_date: string | null;
  staging_percentage: number | null;
  feed_state: BuildFeedState;
  sources: BuildSource[];
  verification: BuildVerification;
  first_seen_at: string;
  last_seen_at: string;
  feed_seen_at: string | null;
  github: GithubLink | null;
}

export interface StoredGithubRelease {
  tag: string;
  version: string;
  name: string;
  prerelease: boolean;
  draft: boolean;
  published_at: string | null;
  created_at: string | null;
  html_url: string;
  assets_count: number;
}

export interface StoredGithub {
  fetched_at: string;
  repo: string;
  releases: StoredGithubRelease[];
  etag?: string | null;
}

export interface ProbeCacheEntry {
  http_status: number | null;
  at: string;
}

export interface SyncReport {
  started_at: string;
  finished_at: string;
  trigger: 'scheduled' | 'request' | 'manual';
  feeds: { channel: TrackedChannel; status: FeedStatus; version: string | null }[];
  github: { ok: boolean; releases: number; error: string | null };
  probes: { attempted: number; found: number; budget: number };
  new_versions: string[];
  missing_versions: string[];
  errors: string[];
}

/** Persisted tracker state under KV key `state`. */
export interface TrackerState {
  schema_version: 1;
  created_at: string;
  updated_at: string;
  feeds: Record<TrackedChannel, FeedView>;
  builds: StoredBuild[];
  github: StoredGithub | null;
  last_sync: SyncReport | null;
  feed_cache?: Partial<Record<TrackedChannel, FeedCache>>;
  probe_cache: Record<string, ProbeCacheEntry>;
  sync_history: SyncReport[];
}
