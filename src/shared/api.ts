import type {
  BuildFeedState, BuildSource, BuildStatus, Channel, FeedStatus, FeedView, SyncReport, TrackedChannel,
} from './types';

/** Double-quoted JSON error envelope used by every non-2xx API response. */
export type ErrorCode =
  | 'unknown_channel'
  | 'channel_unavailable'
  | 'build_not_found'
  | 'version_not_found'
  | 'version_unavailable'
  | 'invalid_version'
  | 'invalid_format'
  | 'method_not_allowed'
  | 'not_found'
  | 'upstream_unavailable'
  | 'internal_error';

export interface ErrorResponse {
  error: {
    code: ErrorCode;
    message: string;
    valid_channels?: string[];
  };
}

export interface GithubLinkView {
  tag: string | null;
  release_url: string | null;
  published_at: string | null;
  prerelease: boolean | null;
  exact: boolean;
}

export interface BuildVerificationView {
  status: BuildStatus;
  http_status: number | null;
  checked_at: string | null;
  last_modified: string | null;
  etag: string | null;
}

export interface BuildMirrorView {
  channel: Channel;
  url: string;
  download_url: string;
}

/** Build view returned by the API (absolute download_url). */
export interface BuildView {
  channel: Channel;
  version: string;
  filename: string;
  url: string;
  download_url: string;
  size: number | null;
  sha512: string | null;
  release_date: string | null;
  staging_percentage: number | null;
  feed_state: BuildFeedState;
  sources: BuildSource[];
  verification: BuildVerificationView;
  first_seen_at: string;
  last_seen_at: string;
  github: GithubLinkView | null;
  mirrors: BuildMirrorView[];
}

export interface ChannelApiLinks {
  latest: string;
  latest_json: string;
  download_latest: string;
  download_version: string;
  versions: string;
  channel: string;
}

export interface ChannelView {
  channel: Channel;
  latest: BuildView | null;
  feed: FeedView;
  versions: BuildView[];
  count: number;
  api: ChannelApiLinks;
}

/** JSON body for `GET .../{channel}/latest?format=json` (or Accept: application/json). */
export interface LatestResponse extends BuildView {
  observed_at: string;
  api: {
    latest: string;
    download: string;
    versions: string;
  };
}

export interface VersionsResponse {
  channel: Channel;
  latest: string | null;
  count: number;
  versions: BuildView[];
  feed: FeedView;
  observed_at: string;
}

export interface FeedsResponse {
  observed_at: string | null;
  feeds: Record<TrackedChannel, FeedView>;
}

export interface GithubCdnBuildView {
  channel: Channel;
  version: string;
  feed_state: BuildFeedState;
  status: BuildStatus;
  url: string;
  download_url: string;
  size: number | null;
  last_modified: string | null;
}

export interface GithubReleaseView {
  tag: string;
  version: string;
  name: string;
  prerelease: boolean;
  draft: boolean;
  published_at: string | null;
  created_at: string | null;
  html_url: string;
  assets_count: number;
  cdn_builds: GithubCdnBuildView[];
  dated_builds: string[];
  linux_appimage: boolean;
  feed_referenced: boolean;
  /** Hours between GitHub release publish and earliest CDN Last-Modified; null when unknown. */
  lag_hours: number | null;
}

export interface ReleasesResponse {
  fetched_at: string | null;
  repo: string;
  releases: GithubReleaseView[];
}

export interface OverviewResponse {
  site: {
    name: string;
    unofficial: true;
    disclaimer: string;
    disclaimer_en: string;
    upstream_site: string;
    upstream_repo: string;
  };
  generated_at: string;
  state_updated_at: string | null;
  channels: Record<Channel, ChannelView>;
  feeds: Record<TrackedChannel, FeedView>;
  builds: BuildView[];
  hidden_builds: BuildView[];
  github: {
    fetched_at: string | null;
    repo: string;
    releases: GithubReleaseView[];
  } | null;
  stats: {
    total_builds: number;
    hidden_builds: number;
    releases: number;
    releases_with_linux_appimage: number;
    latest_nightly: string | null;
    latest_develop: string | null;
    hidden_versions: string[];
    stored_source: 'kv' | 'memory';
  };
  sync: SyncReport | null;
  api: {
    base: string;
    overview: string;
    latest: string;
    download_latest: string;
    download_version: string;
    versions: string;
    github: string;
    health: string;
  };
}

export interface HealthResponse {
  status: 'ok';
  service: 'dsh-desktop-linux-tracker';
  version: '1';
  now: string;
  state_updated_at: string | null;
  channels: { nightly: string | null; develop: string | null };
}

export interface FeedStatusView {
  status: FeedStatus;
}
