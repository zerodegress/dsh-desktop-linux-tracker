import { parse } from 'yaml';
import { valid } from 'semver';
import {
  CDN_BIN_DIR,
  DEVELOP_SUBDIR,
  cdnAppImageUrl,
  cdnFeedUrl,
} from '../shared/constants';
import type { Channel, FeedCache, FeedFile, FeedStatus, FeedView, TrackedChannel } from '../shared/types';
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

const FEED_LINE_KEY = /^([A-Za-z0-9_.-]+):(?:\s+(.*))?$/;

interface FeedLine {
  indent: number;
  text: string;
}

function unsupportedFeedSyntax(): never {
  throw new Error('unsupported');
}

function feedLines(text: string): FeedLine[] {
  const lines: FeedLine[] = [];
  for (const raw of text.split(/\r?\n/)) {
    if (raw.includes('\t')) unsupportedFeedSyntax();
    const trimmed = raw.replace(/\s+$/, '');
    if (trimmed.trim() === '') continue;
    const leading = /^ */.exec(trimmed);
    const indent = leading === null ? 0 : leading[0].length;
    const body = trimmed.slice(indent);
    if (body.startsWith('#')) continue;
    lines.push({ indent, text: body });
  }
  return lines;
}

function parseScalarToken(raw: string): unknown {
  const value = raw.trim();
  if (value === '') return null;
  if (value.startsWith("'")) {
    if (value.length < 2 || !value.endsWith("'")) unsupportedFeedSyntax();
    return value.slice(1, -1).replaceAll("''", "'");
  }
  if (value.startsWith('"')) {
    if (value.length < 2 || !value.endsWith('"')) unsupportedFeedSyntax();
    const inner = value.slice(1, -1);
    if (/\\[^"\\]/.test(inner)) unsupportedFeedSyntax();
    return inner.replaceAll('\\"', '"').replaceAll('\\\\', '\\');
  }
  if (/^[[\]{}&*!|>%@`]/.test(value) || value.startsWith('---') || value.startsWith('...')) unsupportedFeedSyntax();
  if (/(^|\s)#/.test(value)) unsupportedFeedSyntax();
  if (value === 'null' || value === '~') return null;
  if (value === 'true') return true;
  if (value === 'false') return false;
  if (/^-?(?:0|[1-9][0-9]*)$/.test(value)) return Number(value);
  if (/^-?(?:0|[1-9][0-9]*)\.[0-9]+$/.test(value)) return Number(value);
  return value;
}

function parseBlockScalar(
  lines: readonly FeedLine[],
  start: number,
  parentIndent: number,
  header: string,
): { value: string; next: number } {
  const folded = header.startsWith('>');
  const chomp = header.endsWith('-') ? '-' : header.endsWith('+') ? '+' : '';
  let index = start;
  let contentIndent: number | null = null;
  const parts: string[] = [];
  while (index < lines.length && lines[index].indent > parentIndent) {
    const line = lines[index];
    if (contentIndent === null) contentIndent = line.indent;
    if (line.indent < contentIndent) unsupportedFeedSyntax();
    parts.push(' '.repeat(line.indent - contentIndent) + line.text);
    index += 1;
  }
  if (parts.length === 0) unsupportedFeedSyntax();
  let value = folded ? parts.map((part) => part.trim()).join(' ') : parts.join('\n');
  if (chomp !== '+') value = value.replace(/\n+$/, '');
  return { value, next: index };
}

function parseValueAt(
  lines: readonly FeedLine[],
  next: number,
  raw: string,
  parentIndent: number,
): { value: unknown; next: number } {
  const token = raw.trim();
  if (/^[>|][+-]?$/.test(token)) return parseBlockScalar(lines, next, parentIndent, token);
  if (token === '') {
    if (next < lines.length && lines[next].indent > parentIndent) unsupportedFeedSyntax();
    return { value: null, next };
  }
  return { value: parseScalarToken(token), next };
}

function parseFilesBlock(
  lines: readonly FeedLine[],
  start: number,
): { items: Record<string, unknown>[]; next: number } {
  let index = start;
  const items: Record<string, unknown>[] = [];
  let itemIndent: number | null = null;
  while (index < lines.length) {
    const line = lines[index];
    if (line.indent === 0) break;
    if (itemIndent === null) {
      if (!line.text.startsWith('- ')) unsupportedFeedSyntax();
      itemIndent = line.indent;
    }
    if (line.indent !== itemIndent || !line.text.startsWith('- ')) unsupportedFeedSyntax();
    const keyIndent = itemIndent + 2;
    const item: Record<string, unknown> = {};
    const first = FEED_LINE_KEY.exec(line.text.slice(2));
    if (first === null) unsupportedFeedSyntax();
    index += 1;
    const firstValue = parseValueAt(lines, index, first[2] ?? '', keyIndent);
    item[first[1]] = firstValue.value;
    index = firstValue.next;
    while (index < lines.length && lines[index].indent > itemIndent) {
      const entry = lines[index];
      if (entry.indent !== keyIndent) unsupportedFeedSyntax();
      const match = FEED_LINE_KEY.exec(entry.text);
      if (match === null) unsupportedFeedSyntax();
      index += 1;
      const parsed = parseValueAt(lines, index, match[2] ?? '', keyIndent);
      item[match[1]] = parsed.value;
      index = parsed.next;
    }
    items.push(item);
  }
  return { items, next: index };
}

function parseFeedDocument(text: string): Record<string, unknown> | null {
  try {
    const lines = feedLines(text);
    const doc: Record<string, unknown> = {};
    let index = 0;
    while (index < lines.length) {
      const line = lines[index];
      if (line.indent !== 0) unsupportedFeedSyntax();
      const match = FEED_LINE_KEY.exec(line.text);
      if (match === null) unsupportedFeedSyntax();
      const key = match[1];
      const raw = match[2] ?? '';
      index += 1;
      if (key === 'files') {
        const token = raw.trim();
        if (token === '[]') {
          doc.files = [];
          continue;
        }
        if (token !== '') unsupportedFeedSyntax();
        const result = parseFilesBlock(lines, index);
        doc.files = result.items;
        index = result.next;
        continue;
      }
      const parsed = parseValueAt(lines, index, raw, 0);
      doc[key] = parsed.value;
      index = parsed.next;
    }
    return doc;
  } catch {
    return null;
  }
}

function parseStagingPercentage(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) return Number(value);
  return null;
}

export function parseFeedYaml(text: string): ParseFeedResult {
  let doc: unknown;
  const fastDoc = parseFeedDocument(text);
  if (fastDoc !== null) {
    doc = fastDoc;
  } else {
    try {
      doc = parse(text);
    } catch (error) {
      return { ok: false, error: `invalid YAML: ${errorMessage(error)}` };
    }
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
  raw: string | null;
}

export interface FeedCacheContext {
  view: FeedView;
  cache: FeedCache;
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
  cached: FeedCacheContext | null = null,
): Promise<FeedFetchResult> {
  const base = emptyFeedView(cfg, channel, nowIso);
  const failed = (status: FeedStatus, httpStatus: number | null, error: string): FeedFetchResult => ({
    view: { ...base, status, http_status: httpStatus, error },
    path: null,
    sha512Top: null,
    raw: null,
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

  if (
    cached !== null &&
    cached.cache.raw === text &&
    cached.view.channel === channel &&
    cached.view.status === 'ok' &&
    cached.view.version !== null
  ) {
    return {
      view: {
        ...cached.view,
        url: base.url,
        status: 'ok',
        http_status: 200,
        fetched_at: nowIso,
        last_modified: lastModified,
        etag,
        error: null,
      },
      path: cached.cache.path,
      sha512Top: cached.cache.sha512_top,
      raw: text,
    };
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
    raw: text,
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
