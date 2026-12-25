import type { Channel, TrackedChannel } from './types';

/** API path prefix for all v1 endpoints. */
export const API_PREFIX = '/v1/dsh-desktop/linux-x86_64/appimage';

/** Channels that have live official updater feeds. */
export const CHANNELS: readonly Channel[] = ['nightly', 'develop'];

/** All channels including the not-yet-published stable feed (tracked for analysis). */
export const TRACKED_CHANNELS: readonly TrackedChannel[] = ['nightly', 'develop', 'stable'];

/** Accepted public channel aliases: `dev` is an alias of `develop`. */
export const CHANNEL_ALIASES: Readonly<Record<string, Channel>> = {
  nightly: 'nightly',
  develop: 'develop',
  dev: 'develop',
};

/** Known channel words that exist conceptually but are not published on the CDN. */
export const UNAVAILABLE_CHANNELS: readonly string[] = ['stable', 'latest', 'beta', 'rc'];

export const DEFAULT_CDN_BASE_URL = 'https://download.deepseek.com/dsh-desk';
export const DEFAULT_GITHUB_API_ORIGIN = 'https://api.github.com';
export const DEFAULT_GITHUB_REPO = 'deepseek-ai/deepseek-harness';
export const UPSTREAM_SITE_URL = 'https://www.deepseek.com/harness';
export const UPSTREAM_REPO_URL = 'https://github.com/deepseek-ai/deepseek-harness';

export const SITE_NAME = 'DSH Linux Tracker';
export const SITE_TAGLINE = 'DeepSeek Harness Linux 构建追踪';
export const SITE_DESCRIPTION =
  '非官方社区站点：持续追踪 DeepSeek Harness 官方 CDN 上的 Linux x86_64 AppImage（nightly / develop），并对照 GitHub 发版分析。';
export const DISCLAIMER =
  '本站为非官方社区项目，与 DeepSeek 官方无任何关联；安装包均直接来自官方 CDN，本站不镜像、不分发二进制文件。';

/** Electron-updater feed keys. */
export const FEED_PATHS: Readonly<Record<TrackedChannel, string>> = {
  nightly: 'feeds/linux-x64/nightly-linux.yml',
  develop: 'feeds/linux-x64/develop-linux.yml',
  stable: 'feeds/linux-x64/stable-linux.yml',
};

export const CDN_BIN_DIR = 'bin/linux-x64';
export const DEVELOP_SUBDIR = 'develop';

/** Official production packaging for Linux AppImage started around this date (UTC). */
export const PROBE_MIN_RELEASE_DATE = '2026-12-15T00:00:00.000Z';

/** Maximum solver/report constants. */
export const MAX_SYNC_HISTORY = 20;
export const MAX_PROBE_CACHE = 3000;

/** Publicly disclosed dated build (source: GitHub Discussion). Always probed first. */
export const SEED_BUILDS: readonly { channel: Channel; version: string; note: string }[] = [
  {
    channel: 'nightly',
    version: '0.3.0-rc.4.20261218.27',
    note: '社区披露的带日期编号测试构建',
  },
];

/** Version strings accepted in URL path segments. */
export const VERSION_PATTERN = /^[0-9A-Za-z][0-9A-Za-z.+-]*$/;

/** Default GitHub issue/PR search used to discover CDN links referenced by users. */
export const DEFAULT_GITHUB_SEARCH_QUERY = '"download.deepseek.com/dsh-desk/bin/linux-x64"';

/** Regex that extracts an official AppImage URL (and its version/channel) from text. */
export const APPIMAGE_URL_PATTERN =
  /https:\/\/download\.deepseek\.com\/dsh-desk\/bin\/linux-x64\/(develop\/)?deepseek-harness-([0-9][0-9A-Za-z.+-]*)-linux-x86_64\.AppImage/g;

export function appImageFilename(version: string): string {
  return `deepseek-harness-${version}-linux-x86_64.AppImage`;
}

/** Official CDN bin path (relative to CDN base) for a channel + version. */
export function cdnAppImagePath(channel: Channel, version: string): string {
  const dir = channel === 'develop' ? `${CDN_BIN_DIR}/${DEVELOP_SUBDIR}` : CDN_BIN_DIR;
  return `${dir}/${appImageFilename(version)}`;
}

/** Absolute official CDN AppImage URL. */
export function cdnAppImageUrl(base: string, channel: Channel, version: string): string {
  return `${base.replace(/\/+$/, '')}/${cdnAppImagePath(channel, version)}`;
}

/** Absolute official feed URL. */
export function cdnFeedUrl(base: string, channel: TrackedChannel): string {
  return `${base.replace(/\/+$/, '')}/${FEED_PATHS[channel]}`;
}

export function apiLatestPath(channel: Channel): string {
  return `${API_PREFIX}/${channel}/latest`;
}

export function apiDownloadLatestPath(channel: Channel): string {
  return `${API_PREFIX}/${channel}/download/latest`;
}

export function apiDownloadVersionPath(channel: Channel, version: string): string {
  return `${API_PREFIX}/${channel}/download/${encodeURIComponent(version)}`;
}

export function apiVersionsPath(channel: Channel): string {
  return `${API_PREFIX}/${channel}/versions`;
}

export function apiChannelPath(channel: Channel): string {
  return `${API_PREFIX}/${channel}`;
}
