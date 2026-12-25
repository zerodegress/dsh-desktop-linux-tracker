import { MAX_PROBE_CACHE, SEED_BUILDS, VERSION_PATTERN, cdnAppImageUrl } from '../shared/constants';
import type {
  BuildSource,
  BuildStatus,
  BuildVerification,
  Channel,
  ProbeCacheEntry,
  StoredBuild,
  StoredGithubRelease,
  TrackerState,
} from '../shared/types';
import { addBuildSources, buildFilename, buildKey, findBuild } from './builds';
import type { FetchLike, WorkerConfig } from './env';
import type { IssueCandidate } from './github';
import { isInsideCdnUrl } from './url';
import { errorMessage, parseContentLength, parseTimeMs, toIsoOrNull, utcDateStamp, addUtcDays } from './util';
import { CHANNEL_SEQUENCE, channelOrder, compareVersionsDesc } from './version';

export interface ProbeCandidate {
  url: string;
  channel: Channel;
  version: string;
  sources: BuildSource[];
}

interface ProbeableRelease {
  version: string;
  publishedMs: number;
  date: Date;
}

function probeableRelease(release: StoredGithubRelease, cfg: WorkerConfig): ProbeableRelease | null {
  if (!release.tag.startsWith('dsh-v')) return null;
  if (!VERSION_PATTERN.test(release.version)) return null;
  const publishedMs = parseTimeMs(release.published_at);
  if (publishedMs === null || publishedMs < cfg.releaseMinDateMs) return null;
  return { version: release.version, publishedMs, date: new Date(publishedMs) };
}

export function generateProbeCandidates(
  cfg: WorkerConfig,
  releases: readonly StoredGithubRelease[],
  issueCandidates: readonly IssueCandidate[],
): ProbeCandidate[] {
  const raw: { url: string; channel: Channel; version: string; source: BuildSource }[] = [];

  for (const seed of SEED_BUILDS) {
    if (!VERSION_PATTERN.test(seed.version)) continue;
    for (const channel of CHANNEL_SEQUENCE) {
      raw.push({
        url: cdnAppImageUrl(cfg.cdnBase, channel, seed.version),
        channel,
        version: seed.version,
        source: 'seed',
      });
    }
  }

  const probeable = releases
    .map((release) => probeableRelease(release, cfg))
    .filter((info): info is ProbeableRelease => info !== null)
    .toSorted((a, b) => b.publishedMs - a.publishedMs);

  for (const info of probeable) {
    for (const channel of CHANNEL_SEQUENCE) {
      raw.push({
        url: cdnAppImageUrl(cfg.cdnBase, channel, info.version),
        channel,
        version: info.version,
        source: 'github-tag',
      });
    }
  }

  for (const candidate of issueCandidates) {
    if (!VERSION_PATTERN.test(candidate.version)) continue;
    raw.push({
      url: cdnAppImageUrl(cfg.cdnBase, candidate.channel, candidate.version),
      channel: candidate.channel,
      version: candidate.version,
      source: 'github-issue',
    });
  }

  for (const info of probeable.slice(0, 2)) {
    for (const dayOffset of [0, 1]) {
      const stamp = utcDateStamp(addUtcDays(info.date, dayOffset));
      for (let run = 1; run <= 30; run += 1) {
        for (const suffix of ['', '.1']) {
          const version = `${info.version}.${stamp}.${run}${suffix}`;
          if (!VERSION_PATTERN.test(version)) continue;
          for (const channel of CHANNEL_SEQUENCE) {
            raw.push({
              url: cdnAppImageUrl(cfg.cdnBase, channel, version),
              channel,
              version,
              source: 'probe',
            });
          }
        }
      }
    }
  }

  const merged: ProbeCandidate[] = [];
  const byUrl = new Map<string, ProbeCandidate>();
  for (const item of raw) {
    const existing = byUrl.get(item.url);
    if (existing) {
      if (!existing.sources.includes(item.source)) existing.sources.push(item.source);
      continue;
    }
    const candidate: ProbeCandidate = { url: item.url, channel: item.channel, version: item.version, sources: [item.source] };
    byUrl.set(item.url, candidate);
    merged.push(candidate);
  }
  return merged;
}

export interface HeadOutcome {
  status: BuildStatus;
  http_status: number | null;
  last_modified: string | null;
  etag: string | null;
  content_length: number | null;
  error: string | null;
}

export async function headBuild(fetchFn: FetchLike, url: string): Promise<HeadOutcome> {
  try {
    const response = await fetchFn(url, { method: 'HEAD' });
    const status: BuildStatus = response.status === 200 ? 'available' : response.status === 404 ? 'missing' : 'error';
    return {
      status,
      http_status: response.status,
      last_modified: toIsoOrNull(response.headers.get('last-modified')),
      etag: response.headers.get('etag'),
      content_length: parseContentLength(response.headers.get('content-length')),
      error: status === 'error' ? `HTTP ${response.status}` : null,
    };
  } catch (error) {
    return {
      status: 'error',
      http_status: null,
      last_modified: null,
      etag: null,
      content_length: null,
      error: errorMessage(error),
    };
  }
}

export function verificationFromHead(outcome: HeadOutcome, nowIso: string): BuildVerification {
  return {
    status: outcome.status,
    http_status: outcome.http_status,
    checked_at: nowIso,
    last_modified: outcome.last_modified,
    etag: outcome.etag,
    error: outcome.error,
  };
}

export interface ProbeRunResult {
  attempted: number;
  found: number;
  createdVersions: string[];
  verifiedKeys: string[];
}

export async function runProbes(
  fetchFn: FetchLike,
  state: TrackerState,
  candidates: readonly ProbeCandidate[],
  budget: number,
  nowIso: string,
): Promise<ProbeRunResult> {
  const result: ProbeRunResult = { attempted: 0, found: 0, createdVersions: [], verifiedKeys: [] };
  for (const candidate of candidates) {
    const existing = findBuild(state, candidate.channel, candidate.version);
    if (existing !== undefined) {
      addBuildSources(existing, candidate.sources);
      continue;
    }
    if (Object.prototype.hasOwnProperty.call(state.probe_cache, candidate.url)) continue;
    if (result.attempted >= budget) break;
    result.attempted += 1;
    const outcome = await headBuild(fetchFn, candidate.url);
    if (outcome.status === 'available') {
      result.found += 1;
      const build: StoredBuild = {
        channel: candidate.channel,
        version: candidate.version,
        filename: buildFilename(candidate.url, candidate.version),
        url: candidate.url,
        size: outcome.content_length,
        sha512: null,
        release_date: null,
        staging_percentage: null,
        feed_state: 'never-referenced',
        sources: [...candidate.sources],
        verification: {
          status: 'available',
          http_status: outcome.http_status,
          checked_at: nowIso,
          last_modified: outcome.last_modified,
          etag: outcome.etag,
          error: null,
        },
        first_seen_at: nowIso,
        last_seen_at: nowIso,
        feed_seen_at: null,
        github: null,
      };
      state.builds.push(build);
      result.createdVersions.push(candidate.version);
      result.verifiedKeys.push(buildKey(candidate.channel, candidate.version));
    } else {
      state.probe_cache[candidate.url] = { http_status: outcome.http_status, at: nowIso };
    }
  }
  return result;
}

export function pruneProbeCache(cache: Record<string, ProbeCacheEntry>): void {
  const keys = Object.keys(cache);
  if (keys.length <= MAX_PROBE_CACHE) return;
  const entries = keys.map((key) => ({ key, at: parseTimeMs(cache[key]?.at ?? null) ?? Number.NEGATIVE_INFINITY }));
  const sorted = entries.toSorted((a, b) => {
    if (a.at !== b.at) return a.at - b.at;
    return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
  });
  const removeCount = sorted.length - MAX_PROBE_CACHE;
  for (let index = 0; index < removeCount; index += 1) {
    delete cache[sorted[index].key];
  }
}

export function pickReverifyTargets(
  state: TrackerState,
  cfg: WorkerConfig,
  skipKeys: ReadonlySet<string>,
  limit: number,
): StoredBuild[] {
  const decorated = state.builds
    .filter((build) => {
      if (skipKeys.has(buildKey(build.channel, build.version))) return false;
      return isInsideCdnUrl(build.url, cfg.cdnBase);
    })
    .map((build) => ({
      build,
      at: parseTimeMs(build.verification.checked_at) ?? Number.NEGATIVE_INFINITY,
    }));
  const sorted = decorated.toSorted((a, b) => {
    if (a.at !== b.at) return a.at - b.at;
    const channelDiff = channelOrder(a.build.channel) - channelOrder(b.build.channel);
    if (channelDiff !== 0) return channelDiff;
    return compareVersionsDesc(a.build.version, b.build.version);
  });
  return sorted.slice(0, limit).map((entry) => entry.build);
}

export interface ReverifyResult {
  attempted: number;
  missingVersions: string[];
  checkedKeys: string[];
}

export async function reverifyBuilds(
  fetchFn: FetchLike,
  cfg: WorkerConfig,
  state: TrackerState,
  nowIso: string,
  skipKeys: ReadonlySet<string>,
  limit = 4,
): Promise<ReverifyResult> {
  const targets = pickReverifyTargets(state, cfg, skipKeys, limit);
  const result: ReverifyResult = { attempted: 0, missingVersions: [], checkedKeys: [] };
  for (const build of targets) {
    result.attempted += 1;
    const previous = build.verification.status;
    const outcome = await headBuild(fetchFn, build.url);
    build.verification = verificationFromHead(outcome, nowIso);
    result.checkedKeys.push(buildKey(build.channel, build.version));
    if (outcome.status === 'missing' && previous !== 'missing' && !result.missingVersions.includes(build.version)) {
      result.missingVersions.push(build.version);
    }
  }
  return result;
}
