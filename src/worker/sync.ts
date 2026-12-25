import { CHANNELS, MAX_SYNC_HISTORY, TRACKED_CHANNELS } from '../shared/constants';
import type {
  FeedView,
  SyncReport,
  TrackerState,
  TrackedChannel,
} from '../shared/types';
import { addBuildSources, buildFilename, emptyVerification, findAppImageFile, findBuild, buildKey } from './builds';
import type { Env, FetchLike, WorkerConfig, WorkerContext, WorkerDeps } from './env';
import { MAX_SUBREQUESTS, resolveConfig } from './env';
import { fetchFeed, resolveFeedBuildUrl, type FeedFetchResult } from './feeds';
import {
  fetchGithubReleases,
  fetchGithubTags,
  fetchIssueSearch,
  linkBuildsToReleases,
  mergeGithubTags,
  type IssueCandidate,
} from './github';
import { generateProbeCandidates, headBuild, pruneProbeCache, reverifyBuilds, runProbes, verificationFromHead } from './probes';
import { createEmptyState, loadState, saveState } from './state';
import { isInsideCdnUrl } from './url';
import { cloneJson } from './util';
import { resolveLatestBuild } from './views';

export type SyncTrigger = 'scheduled' | 'request' | 'manual';

const MAX_REVERIFY = 4;

let inflightSync: Promise<SyncReport> | null = null;
let inflightToken: object | null = null;

export function resetInflightSync(): void {
  inflightSync = null;
  inflightToken = null;
}

export function syncTracker(
  env: Env,
  ctx: WorkerContext,
  trigger: SyncTrigger,
  now: Date = new Date(),
  deps: WorkerDeps = {},
): Promise<SyncReport> {
  if (inflightSync !== null) return inflightSync;
  const token = {};
  inflightToken = token;
  const pending = runSync(env, ctx, trigger, now, deps).finally(() => {
    if (inflightToken === token) {
      inflightSync = null;
      inflightToken = null;
    }
  });
  inflightSync = pending;
  return pending;
}

function updateBuildsFromFeed(
  state: TrackerState,
  cfg: WorkerConfig,
  channel: 'nightly' | 'develop',
  feed: FeedView,
  meta: FeedFetchResult,
  nowIso: string,
  newVersions: Set<string>,
): void {
  const version = feed.version;
  if (version === null || version === '') return;
  for (const build of state.builds) {
    if (build.channel === channel && build.feed_state === 'current' && build.version !== version) {
      build.feed_state = 'stale';
    }
  }
  const appImage = findAppImageFile(feed.files);
  const url = resolveFeedBuildUrl(cfg, channel, version, feed.files, meta.path);
  const filename = buildFilename(url, version);
  const size = appImage === null ? null : appImage.size;
  const sha512 = appImage?.sha512 ?? meta.sha512Top ?? null;
  const existing = findBuild(state, channel, version);
  if (existing !== undefined) {
    existing.filename = filename;
    existing.url = url;
    existing.size = size;
    existing.sha512 = sha512;
    existing.release_date = feed.release_date;
    existing.staging_percentage = feed.staging_percentage;
    existing.feed_state = 'current';
    existing.last_seen_at = nowIso;
    existing.feed_seen_at = nowIso;
    addBuildSources(existing, ['feed']);
    return;
  }
  state.builds.push({
    channel,
    version,
    filename,
    url,
    size,
    sha512,
    release_date: feed.release_date,
    staging_percentage: feed.staging_percentage,
    feed_state: 'current',
    sources: ['feed'],
    verification: emptyVerification(),
    first_seen_at: nowIso,
    last_seen_at: nowIso,
    feed_seen_at: nowIso,
    github: null,
  });
  newVersions.add(version);
}

async function runSync(
  env: Env,
  ctx: WorkerContext,
  trigger: SyncTrigger,
  now: Date,
  deps: WorkerDeps,
): Promise<SyncReport> {
  void ctx;
  const cfg = resolveConfig(env);
  const nowIso = now.toISOString();
  const fetchFn: FetchLike = deps.fetch ?? ((input, init) => fetch(input, init));
  const loaded = await loadState(env, cfg, nowIso);
  const state = loaded.state === null ? createEmptyState(cfg, nowIso) : cloneJson(loaded.state);
  const feedCache = state.feed_cache ?? {};
  state.feed_cache = feedCache;
  const report: SyncReport = {
    started_at: nowIso,
    finished_at: nowIso,
    trigger,
    feeds: [],
    github: { ok: false, releases: 0, error: null },
    probes: { attempted: 0, found: 0, budget: cfg.probeBudget },
    new_versions: [],
    missing_versions: [],
    errors: [],
  };
  const newVersions = new Set<string>();
  const missingVersions = new Set<string>();
  const verified = new Set<string>();
  const calls = { count: 0 };
  const trackedFetch: FetchLike = (input, init) => {
    calls.count += 1;
    return fetchFn(input, init);
  };

  const feedResults = await Promise.all(
    TRACKED_CHANNELS.map(async (channel: TrackedChannel) => {
      const previousView = state.feeds[channel];
      const cachedEntry = feedCache[channel];
      const cached = cachedEntry !== undefined && previousView.status === 'ok' && previousView.version !== null
        ? { view: previousView, cache: cachedEntry }
        : null;
      return {
        channel,
        result: await fetchFeed(trackedFetch, cfg, channel, nowIso, cached),
      };
    }),
  );
  const feedMeta = new Map<TrackedChannel, FeedFetchResult>();
  for (const { channel, result } of feedResults) {
    state.feeds[channel] = result.view;
    feedMeta.set(channel, result);
    report.feeds.push({ channel, status: result.view.status, version: result.view.version });
    if (result.view.status === 'ok' && result.raw !== null) {
      feedCache[channel] = { raw: result.raw, path: result.path, sha512_top: result.sha512Top };
    } else {
      delete feedCache[channel];
    }
    if (result.view.status === 'error') {
      report.errors.push(`feed ${channel}: ${result.view.error ?? 'error'}`);
    }
  }

  for (const channel of CHANNELS) {
    const feed = state.feeds[channel];
    const meta = feedMeta.get(channel);
    if (feed.status !== 'ok' || feed.version === null || meta === undefined) continue;
    updateBuildsFromFeed(state, cfg, channel, feed, meta, nowIso, newVersions);
  }

  for (const channel of CHANNELS) {
    const latest = resolveLatestBuild(state, channel);
    if (latest === null) continue;
    if (!isInsideCdnUrl(latest.url, cfg.cdnBase)) continue;
    verified.add(buildKey(channel, latest.version));
    const previous = latest.verification.status;
    const outcome = await headBuild(trackedFetch, latest.url);
    latest.verification = verificationFromHead(outcome, nowIso);
    if (outcome.status === 'missing' && previous !== 'missing') missingVersions.add(latest.version);
  }

  const githubResult = await fetchGithubReleases(trackedFetch, cfg, state.github);
  if (githubResult.ok) {
    let releases = githubResult.notModified ? (state.github?.releases ?? []) : githubResult.releases;
    const canSpendTagCall =
      calls.count + 1 + (cfg.issueSearch ? 1 : 0) + MAX_REVERIFY + cfg.effectiveProbeBudget <= MAX_SUBREQUESTS;
    if (canSpendTagCall) {
      const tags = await fetchGithubTags(trackedFetch, cfg);
      if (tags !== null) releases = mergeGithubTags(releases, tags, cfg);
    }
    state.github = {
      fetched_at: nowIso,
      repo: cfg.githubRepo,
      releases,
      etag: githubResult.etag ?? state.github?.etag ?? null,
    };
    report.github = { ok: true, releases: releases.length, error: null };
  } else {
    const error = githubResult.error ?? 'GitHub request failed';
    report.github = { ok: false, releases: 0, error };
    report.errors.push(`github: ${error}`);
  }

  let issueCandidates: IssueCandidate[] = [];
  if (cfg.issueSearch) {
    const search = await fetchIssueSearch(trackedFetch, cfg);
    if (search.ok) {
      issueCandidates = search.candidates;
    } else {
      report.errors.push(`issue search: ${search.error ?? 'failed'}`);
    }
  }

  const candidates = generateProbeCandidates(cfg, state.github?.releases ?? [], issueCandidates);
  const probeResult = await runProbes(trackedFetch, state, candidates, cfg.effectiveProbeBudget, nowIso);
  for (const version of probeResult.createdVersions) newVersions.add(version);
  for (const key of probeResult.verifiedKeys) verified.add(key);
  report.probes = { attempted: probeResult.attempted, found: probeResult.found, budget: cfg.probeBudget };

  linkBuildsToReleases(state);
  const reverifyResult = await reverifyBuilds(trackedFetch, cfg, state, nowIso, verified, MAX_REVERIFY);
  for (const version of reverifyResult.missingVersions) missingVersions.add(version);
  pruneProbeCache(state.probe_cache);

  report.new_versions = [...newVersions];
  report.missing_versions = [...missingVersions];
  report.finished_at = new Date().toISOString();
  state.updated_at = nowIso;
  state.last_sync = report;
  state.sync_history = [...state.sync_history, report].slice(-MAX_SYNC_HISTORY);
  await saveState(env, state);
  return report;
}
