import {
  API_PREFIX,
  DISCLAIMER,
  SITE_NAME,
  UPSTREAM_REPO_URL,
  UPSTREAM_SITE_URL,
  apiChannelPath,
  apiDownloadLatestPath,
  apiDownloadVersionPath,
  apiLatestPath,
  apiVersionsPath,
} from '../shared/constants';
import type {
  BuildMirrorView,
  BuildView,
  ChannelApiLinks,
  ChannelView,
  FeedsResponse,
  GithubCdnBuildView,
  GithubLinkView,
  GithubReleaseView,
  HealthResponse,
  LatestResponse,
  OverviewResponse,
  ReleasesResponse,
  VersionsResponse,
} from '../shared/api';
import type { Channel, GithubLink, StoredBuild, TrackerState } from '../shared/types';
import type { WorkerConfig } from './env';
import { channelOrder, compareVersionsDesc, sortBuildsBySemverDesc } from './version';
import { parseTimeMs, roundTo } from './util';

export const UNOFFICIAL_DISCLAIMER_EN =
  'Unofficial community project; not affiliated with DeepSeek. Downloads link directly to the official CDN.';

export function requestOrigin(requestUrl: string): string {
  try {
    return new URL(requestUrl).origin;
  } catch {
    return '';
  }
}

export function resolveOrigin(cfg: WorkerConfig, requestUrl: string): string {
  return cfg.siteOrigin ?? requestOrigin(requestUrl);
}

function toGithubLinkView(link: GithubLink | null): GithubLinkView | null {
  if (link === null) return null;
  return {
    tag: link.tag,
    release_url: link.release_url,
    published_at: link.published_at,
    prerelease: link.prerelease,
    exact: link.exact,
  };
}

export function toBuildView(build: StoredBuild, state: TrackerState, origin: string): BuildView {
  const mirrorChannel: Channel = build.channel === 'nightly' ? 'develop' : 'nightly';
  const mirrors: BuildMirrorView[] = state.builds
    .filter((candidate) => candidate.channel === mirrorChannel && candidate.version === build.version)
    .map((candidate) => ({
      channel: mirrorChannel,
      url: candidate.url,
      download_url: `${origin}${apiDownloadVersionPath(mirrorChannel, candidate.version)}`,
    }));
  return {
    channel: build.channel,
    version: build.version,
    filename: build.filename,
    url: build.url,
    download_url: `${origin}${apiDownloadVersionPath(build.channel, build.version)}`,
    size: build.size,
    sha512: build.sha512,
    release_date: build.release_date,
    staging_percentage: build.staging_percentage,
    feed_state: build.feed_state,
    sources: [...build.sources],
    verification: {
      status: build.verification.status,
      http_status: build.verification.http_status,
      checked_at: build.verification.checked_at,
      last_modified: build.verification.last_modified,
      etag: build.verification.etag,
    },
    first_seen_at: build.first_seen_at,
    last_seen_at: build.last_seen_at,
    github: toGithubLinkView(build.github),
    mirrors,
  };
}

function sortedChannelBuilds(state: TrackerState, channel: Channel): StoredBuild[] {
  return sortBuildsBySemverDesc(state.builds.filter((build) => build.channel === channel));
}

export function resolveLatestBuild(state: TrackerState, channel: Channel): StoredBuild | null {
  const builds = state.builds.filter((build) => build.channel === channel);
  const current = sortBuildsBySemverDesc(
    builds.filter((build) => build.feed_state === 'current' && build.verification.status !== 'missing'),
  )[0];
  if (current !== undefined) return current;
  const available = sortBuildsBySemverDesc(builds.filter((build) => build.verification.status === 'available'))[0];
  if (available !== undefined) return available;
  return sortBuildsBySemverDesc(builds.filter((build) => build.verification.status !== 'missing'))[0] ?? null;
}

export function sortBuildsForOverview(builds: readonly StoredBuild[]): StoredBuild[] {
  return builds.toSorted((a, b) => {
    const byChannel = channelOrder(a.channel) - channelOrder(b.channel);
    if (byChannel !== 0) return byChannel;
    return compareVersionsDesc(a.version, b.version);
  });
}

export function hiddenBuilds(state: TrackerState): StoredBuild[] {
  return state.builds
    .filter((build) => build.feed_state === 'never-referenced' && build.verification.status === 'available')
    .toSorted((a, b) => {
      const byVersion = compareVersionsDesc(a.version, b.version);
      if (byVersion !== 0) return byVersion;
      return channelOrder(a.channel) - channelOrder(b.channel);
    });
}

export function channelApiLinks(channel: Channel, origin: string): ChannelApiLinks {
  return {
    latest: `${origin}${apiLatestPath(channel)}`,
    latest_json: `${origin}${apiLatestPath(channel)}?format=json`,
    download_latest: `${origin}${apiDownloadLatestPath(channel)}`,
    download_version: `${origin}${API_PREFIX}/${channel}/download/{version}`,
    versions: `${origin}${apiVersionsPath(channel)}`,
    channel: `${origin}${apiChannelPath(channel)}`,
  };
}

export function buildChannelView(state: TrackerState, channel: Channel, origin: string): ChannelView {
  const versions = sortedChannelBuilds(state, channel).map((build) => toBuildView(build, state, origin));
  const latest = resolveLatestBuild(state, channel);
  return {
    channel,
    latest: latest === null ? null : toBuildView(latest, state, origin),
    feed: state.feeds[channel],
    versions,
    count: versions.length,
    api: channelApiLinks(channel, origin),
  };
}

export function buildLatestResponse(state: TrackerState, channel: Channel, origin: string): LatestResponse | null {
  const latest = resolveLatestBuild(state, channel);
  if (latest === null) return null;
  return {
    ...toBuildView(latest, state, origin),
    observed_at: state.updated_at,
    api: {
      latest: `${origin}${apiLatestPath(channel)}`,
      download: `${origin}${apiDownloadLatestPath(channel)}`,
      versions: `${origin}${apiVersionsPath(channel)}`,
    },
  };
}

export function buildVersionsResponse(state: TrackerState, channel: Channel, origin: string): VersionsResponse {
  const versions = sortedChannelBuilds(state, channel).map((build) => toBuildView(build, state, origin));
  const latest = resolveLatestBuild(state, channel);
  return {
    channel,
    latest: latest === null ? null : latest.version,
    count: versions.length,
    versions,
    feed: state.feeds[channel],
    observed_at: state.updated_at,
  };
}

export function buildFeedsResponse(state: TrackerState): FeedsResponse {
  return { observed_at: state.updated_at, feeds: { ...state.feeds } };
}

export function computeLagHours(publishedAt: string | null, lastModifieds: readonly (string | null)[]): number | null {
  const publishedMs = parseTimeMs(publishedAt);
  if (publishedMs === null) return null;
  let earliest: number | null = null;
  for (const value of lastModifieds) {
    const ms = parseTimeMs(value);
    if (ms === null) continue;
    if (earliest === null || ms < earliest) earliest = ms;
  }
  if (earliest === null) return null;
  return roundTo((earliest - publishedMs) / 3_600_000, 2);
}

export function buildGithubReleaseViews(state: TrackerState, origin: string): GithubReleaseView[] {
  const releases = state.github?.releases ?? [];
  const sorted = sortBuildsForOverview(state.builds);
  return releases.map((release) => {
    const cdnBuilds = sorted.filter(
      (build) => build.version === release.version || (release.version !== '' && build.version.startsWith(`${release.version}.`)),
    );
    const dated: string[] = [];
    for (const build of cdnBuilds) {
      if (build.version !== release.version && !dated.includes(build.version)) dated.push(build.version);
    }
    const cdnViews: GithubCdnBuildView[] = cdnBuilds.map((build) => ({
      channel: build.channel,
      version: build.version,
      feed_state: build.feed_state,
      status: build.verification.status,
      url: build.url,
      download_url: `${origin}${apiDownloadVersionPath(build.channel, build.version)}`,
      size: build.size,
      last_modified: build.verification.last_modified,
    }));
    return {
      tag: release.tag,
      version: release.version,
      name: release.name,
      prerelease: release.prerelease,
      draft: release.draft,
      published_at: release.published_at,
      created_at: release.created_at,
      html_url: release.html_url,
      assets_count: release.assets_count,
      cdn_builds: cdnViews,
      dated_builds: dated.toSorted(compareVersionsDesc),
      linux_appimage: cdnViews.length > 0,
      feed_referenced: cdnBuilds.some((build) => build.feed_state === 'current'),
      lag_hours: computeLagHours(release.published_at, cdnBuilds.map((build) => build.verification.last_modified)),
    };
  });
}

export function buildReleasesResponse(state: TrackerState, cfg: WorkerConfig, origin: string): ReleasesResponse {
  const github = state.github;
  return {
    fetched_at: github === null ? null : github.fetched_at,
    repo: github === null ? cfg.githubRepo : github.repo,
    releases: github === null ? [] : buildGithubReleaseViews(state, origin),
  };
}

function uniqueOrdered(values: readonly string[]): string[] {
  const result: string[] = [];
  for (const value of values) if (!result.includes(value)) result.push(value);
  return result;
}

export function buildOverviewResponse(
  state: TrackerState,
  storedSource: 'kv' | 'memory',
  cfg: WorkerConfig,
  nowIso: string,
  origin: string,
): OverviewResponse {
  const builds = sortBuildsForOverview(state.builds);
  const hidden = hiddenBuilds(state);
  const releases = state.github === null ? [] : buildGithubReleaseViews(state, origin);
  const latestNightly = resolveLatestBuild(state, 'nightly');
  const latestDevelop = resolveLatestBuild(state, 'develop');
  return {
    site: {
      name: SITE_NAME,
      unofficial: true,
      disclaimer: DISCLAIMER,
      disclaimer_en: UNOFFICIAL_DISCLAIMER_EN,
      upstream_site: UPSTREAM_SITE_URL,
      upstream_repo: UPSTREAM_REPO_URL,
    },
    generated_at: nowIso,
    state_updated_at: state.updated_at,
    channels: {
      nightly: buildChannelView(state, 'nightly', origin),
      develop: buildChannelView(state, 'develop', origin),
    },
    feeds: { ...state.feeds },
    builds: builds.map((build) => toBuildView(build, state, origin)),
    hidden_builds: hidden.map((build) => toBuildView(build, state, origin)),
    github: state.github === null
      ? null
      : { fetched_at: state.github.fetched_at, repo: state.github.repo, releases },
    stats: {
      total_builds: state.builds.length,
      hidden_builds: hidden.length,
      releases: releases.length,
      releases_with_linux_appimage: releases.filter((release) => release.linux_appimage).length,
      latest_nightly: latestNightly === null ? null : latestNightly.version,
      latest_develop: latestDevelop === null ? null : latestDevelop.version,
      hidden_versions: uniqueOrdered(hidden.map((build) => build.version)),
      stored_source: storedSource,
    },
    sync: state.last_sync,
    api: {
      base: `${origin}${API_PREFIX}`,
      overview: `${origin}${API_PREFIX}/overview`,
      latest: `${origin}${API_PREFIX}/{channel}/latest`,
      download_latest: `${origin}${API_PREFIX}/{channel}/download/latest`,
      download_version: `${origin}${API_PREFIX}/{channel}/download/{version}`,
      versions: `${origin}${API_PREFIX}/{channel}/versions`,
      github: `${origin}${API_PREFIX}/github`,
      health: `${origin}/v1/health`,
    },
  };
}

export function buildHealthResponse(state: TrackerState | null, nowIso: string): HealthResponse {
  const nightly = state === null ? null : resolveLatestBuild(state, 'nightly');
  const develop = state === null ? null : resolveLatestBuild(state, 'develop');
  return {
    status: 'ok',
    service: 'dsh-desktop-linux-tracker',
    version: '1',
    now: nowIso,
    state_updated_at: state === null ? null : state.updated_at,
    channels: {
      nightly: nightly === null ? null : nightly.version,
      develop: develop === null ? null : develop.version,
    },
  };
}
