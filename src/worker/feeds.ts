import { parse } from 'yaml';
import { valid } from 'semver';
import {
  CDN_BIN_DIR,
  DEVELOP_SUBDIR,
  cdnAppImageUrl,
  cdnFeedUrl,
} from '../shared/constants';
import type { Channel, FeedFile, FeedStatus, FeedView, TrackedChannel } from '../shared/types';
import type { FetchLike, WorkerConfig } from './env';
import { isInsideCdnUrl } from './url';
import { errorMessage, isRecord, stripTrailingSlashes, toIsoOrNull } from './util';

export interface ParsedFeed {
  version: string;
  release_date: string | null;
  staging_percentage: number | null;
  files: FeedFile[];
  path: string | null;
  sha512: string | null;
}

export type ParseFeedResult = { ok: true; value: ParsedFeed } | { ok: false; error: string };

function parseStagingPercentage(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) return Number(value);
  return null;
}

export function parseFeedYaml(text: string): ParseFeedResult {
  let doc: unknown;
  try {
    doc = parse(text);
  } catch (error) {
    return { ok: false, error: `invalid YAML: ${errorMessage(error)}` };
  }
  if (!isRecord(doc)) return { ok: false, error: 'feed YAML is not an object' };
  const rawVersion = doc.version;
  if (typeof rawVersion !== 'string' || rawVersion.trim() === '') {
    return { ok: false, error: 'feed YAML is missing version' };
  }
  const version = rawVersion.trim();
  if (valid(version) === null) return { ok: false, error: `invalid feed version: ${version}` };

  const files: FeedFile[] = [];
  if (Array.isArray(doc.files)) {
    for (const item of doc.files) {
      if (!isRecord(item)) continue;
      if (typeof item.url !== 'string' || item.url.trim() === '') continue;
      files.push({
        url: item.url.trim(),
        sha512: typeof item.sha512 === 'string' && item.sha512 !== '' ? item.sha512 : null,
        size: typeof item.size === 'number' && Number.isFinite(item.size) ? item.size : null,
      });
    }
  }

  let releaseDate: string | null = null;
  const rawDate = doc.releaseDate;
  if (typeof rawDate === 'string') {
    const trimmed = rawDate.trim();
    releaseDate = toIsoOrNull(trimmed) ?? (trimmed === '' ? null : trimmed);
  } else if (rawDate instanceof Date && Number.isFinite(rawDate.getTime())) {
    releaseDate = rawDate.toISOString();
  }

  const pathValue = typeof doc.path === 'string' && doc.path.trim() !== '' ? doc.path.trim() : null;
  const sha512Value = typeof doc.sha512 === 'string' && doc.sha512 !== '' ? doc.sha512 : null;
  const staging = parseStagingPercentage(doc.stagingPercentage) ?? 100;
  return {
    ok: true,
    value: { version, release_date: releaseDate, staging_percentage: staging, files, path: pathValue, sha512: sha512Value },
  };
}

export interface FeedFetchResult {
  view: FeedView;
  path: string | null;
  sha512Top: string | null;
}

export function emptyFeedView(cfg: WorkerConfig, channel: TrackedChannel, nowIso: string): FeedView {
  return {
    channel,
    url: cdnFeedUrl(cfg.cdnBase, channel),
    status: 'error',
    http_status: null,
    version: null,
    release_date: null,
    staging_percentage: null,
    fetched_at: nowIso,
    last_modified: null,
    etag: null,
    files: [],
    error: null,
  };
}

export async function fetchFeed(
  fetchFn: FetchLike,
  cfg: WorkerConfig,
  channel: TrackedChannel,
  nowIso: string,
): Promise<FeedFetchResult> {
  const base = emptyFeedView(cfg, channel, nowIso);
  const failed = (status: FeedStatus, httpStatus: number | null, error: string): FeedFetchResult => ({
    view: { ...base, status, http_status: httpStatus, error },
    path: null,
    sha512Top: null,
  });

  let response: Response;
  try {
    response = await fetchFn(base.url, {
      headers: { accept: 'application/yaml, text/yaml, */*', 'cache-control': 'no-cache' },
    });
  } catch (error) {
    return failed('error', null, errorMessage(error));
  }

  const lastModified = response.headers.get('last-modified');
  const etag = response.headers.get('etag');
  if (response.status !== 200) {
    const status: FeedStatus = response.status === 404 ? 'missing' : 'error';
    const result = failed(status, response.status, `HTTP ${response.status}`);
    result.view.last_modified = lastModified;
    result.view.etag = etag;
    return result;
  }

  let text: string;
  try {
    text = await response.text();
  } catch (error) {
    const result = failed('error', 200, errorMessage(error));
    result.view.last_modified = lastModified;
    result.view.etag = etag;
    return result;
  }

  const parsed = parseFeedYaml(text);
  if (!parsed.ok) {
    const result = failed('error', 200, parsed.error);
    result.view.last_modified = lastModified;
    result.view.etag = etag;
    return result;
  }

  return {
    view: {
      ...base,
      status: 'ok',
      http_status: 200,
      version: parsed.value.version,
      release_date: parsed.value.release_date,
      staging_percentage: parsed.value.staging_percentage,
      files: parsed.value.files,
      last_modified: lastModified,
      etag,
      error: null,
    },
    path: parsed.value.path,
    sha512Top: parsed.value.sha512,
  };
}

function resolveCandidateUrl(base: string, channel: Channel, candidate: string): string | null {
  const raw = candidate.trim();
  if (raw === '') return null;
  if (/^https?:\/\//i.test(raw)) return isInsideCdnUrl(raw, base) ? raw : null;
  if (raw.startsWith('//')) return null;
  if (raw.startsWith('/')) {
    try {
      const origin = new URL(base).origin;
      const absolute = new URL(raw, origin).href;
      return isInsideCdnUrl(absolute, base) ? absolute : null;
    } catch {
      return null;
    }
  }
  const relative = raw.replace(/^\.\//, '');
  if (relative.includes('..')) return null;
  const baseNoSlash = stripTrailingSlashes(base);
  if (relative.includes('bin/linux-x64/')) {
    const absolute = `${baseNoSlash}/${relative.replace(/^\/+/, '')}`;
    return isInsideCdnUrl(absolute, base) ? absolute : null;
  }
  const filename = relative.split(/[?#]/)[0].split('/').pop() ?? '';
  if (filename.toLowerCase().endsWith('.appimage')) {
    const dir = channel === 'develop' ? `${CDN_BIN_DIR}/${DEVELOP_SUBDIR}` : CDN_BIN_DIR;
    const absolute = `${baseNoSlash}/${dir}/${filename}`;
    return isInsideCdnUrl(absolute, base) ? absolute : null;
  }
  return null;
}

export function resolveFeedBuildUrl(
  cfg: WorkerConfig,
  channel: Channel,
  version: string,
  files: readonly FeedFile[],
  path: string | null,
): string {
  const candidates: string[] = [];
  const appImages = files.filter((file) => file.url.split(/[?#]/)[0].toLowerCase().endsWith('.appimage'));
  for (const file of appImages) candidates.push(file.url);
  for (const file of files) if (!appImages.includes(file)) candidates.push(file.url);
  if (path !== null) candidates.push(path);
  for (const candidate of candidates) {
    const resolved = resolveCandidateUrl(cfg.cdnBase, channel, candidate);
    if (resolved !== null) return resolved;
  }
  return cdnAppImageUrl(cfg.cdnBase, channel, version);
}
