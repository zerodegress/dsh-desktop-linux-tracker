import type { BuildSource, BuildVerification, Channel, FeedFile, StoredBuild, TrackerState } from '../shared/types';
import { appImageFilename } from '../shared/constants';

export function filenameFromUrl(url: string): string | null {
  try {
    const parsed = new URL(url);
    const segments = parsed.pathname.split('/').filter((segment) => segment !== '');
    const last = segments[segments.length - 1];
    if (!last) return null;
    try {
      return decodeURIComponent(last);
    } catch {
      return last;
    }
  } catch {
    return null;
  }
}

export function buildFilename(url: string, version: string): string {
  return filenameFromUrl(url) ?? appImageFilename(version);
}

export function findAppImageFile(files: readonly FeedFile[]): FeedFile | null {
  const appImage = files.find((file) => file.url.split(/[?#]/)[0].toLowerCase().endsWith('.appimage'));
  return appImage ?? files[0] ?? null;
}

export function findBuild(state: TrackerState, channel: Channel, version: string): StoredBuild | undefined {
  return state.builds.find((build) => build.channel === channel && build.version === version);
}

export function addBuildSources(build: Pick<StoredBuild, 'sources'>, sources: readonly BuildSource[]): void {
  for (const source of sources) {
    if (!build.sources.includes(source)) build.sources.push(source);
  }
}

export function buildKey(channel: Channel, version: string): string {
  return `${channel}\u0000${version}`;
}

export function emptyVerification(): BuildVerification {
  return {
    status: 'unknown',
    http_status: null,
    checked_at: null,
    last_modified: null,
    etag: null,
    error: null,
  };
}
