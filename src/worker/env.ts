import {
  DEFAULT_CDN_BASE_URL,
  DEFAULT_GITHUB_API_ORIGIN,
  DEFAULT_GITHUB_REPO,
  DEFAULT_GITHUB_SEARCH_QUERY,
  PROBE_MIN_RELEASE_DATE,
} from '../shared/constants';

export interface KVStore {
  get(key: string, type: 'json'): Promise<unknown>;
  put(key: string, value: string): Promise<void>;
}

export interface AssetFetcher {
  fetch(request: Request): Promise<Response>;
}

export interface Env {
  TRACKER_KV?: KVStore;
  ASSETS?: AssetFetcher;
  CDN_BASE_URL?: string;
  GITHUB_API_ORIGIN?: string;
  GITHUB_REPO?: string;
  GITHUB_TOKEN?: string;
  GITHUB_SEARCH_QUERY?: string;
  PROBE_BUDGET?: string;
  SYNC_INTERVAL_MINUTES?: string;
  RELEASE_MIN_DATE?: string;
  ISSUE_SEARCH?: string;
  SITE_ORIGIN?: string;
}

export interface WorkerContext {
  waitUntil(promise: Promise<unknown>): void;
}

export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export interface WorkerDeps {
  fetch?: FetchLike;
  now?: () => Date;
}

export const DEFAULT_PROBE_BUDGET = 20;
export const DEFAULT_SYNC_INTERVAL_MINUTES = 30;
export const MAX_SUBREQUESTS = 45;
export const FIXED_SUBREQUEST_RESERVE = 13;
export const MAX_EFFECTIVE_PROBE_BUDGET = MAX_SUBREQUESTS - FIXED_SUBREQUEST_RESERVE;
export const GITHUB_USER_AGENT = 'dsh-desktop-linux-tracker';

export interface WorkerConfig {
  cdnBase: string;
  githubApiOrigin: string;
  githubRepo: string;
  githubToken: string | null;
  githubSearchQuery: string;
  probeBudget: number;
  effectiveProbeBudget: number;
  syncIntervalMinutes: number;
  releaseMinDate: string;
  releaseMinDateMs: number;
  issueSearch: boolean;
  siteOrigin: string | null;
}

function readString(value: unknown): string | null {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

function normalizeCdnBase(value: unknown): string {
  const raw = readString(value);
  if (!raw) return DEFAULT_CDN_BASE_URL;
  try {
    const url = new URL(raw);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return DEFAULT_CDN_BASE_URL;
    const path = url.pathname.replace(/\/+$/, '');
    return `${url.origin}${path}`;
  } catch {
    return DEFAULT_CDN_BASE_URL;
  }
}

function normalizeOriginSetting(value: unknown, fallback: string): string {
  const raw = readString(value);
  if (!raw) return fallback;
  try {
    const url = new URL(raw);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return fallback;
    const path = url.pathname.replace(/\/+$/, '');
    return `${url.origin}${path}`;
  } catch {
    return fallback;
  }
}

function normalizeSiteOrigin(value: unknown): string | null {
  const raw = readString(value);
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    return url.origin;
  } catch {
    return null;
  }
}

function normalizeRepo(value: unknown): string {
  const raw = readString(value);
  if (!raw) return DEFAULT_GITHUB_REPO;
  const cleaned = raw.replace(/^\/+|\/+$/g, '');
  return /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(cleaned) ? cleaned : DEFAULT_GITHUB_REPO;
}

function readNonNegativeNumber(value: unknown, fallback: number, integer: boolean): number {
  const raw = readString(value);
  if (!raw) return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0) return fallback;
  if (integer && !Number.isInteger(parsed)) return fallback;
  return parsed;
}

function readMinDate(value: unknown): { iso: string; ms: number } {
  const raw = readString(value);
  if (raw) {
    const ms = Date.parse(raw);
    if (Number.isFinite(ms)) return { iso: new Date(ms).toISOString(), ms };
  }
  const ms = Date.parse(PROBE_MIN_RELEASE_DATE);
  return { iso: new Date(ms).toISOString(), ms };
}

export function resolveConfig(env: Env): WorkerConfig {
  const cdnBase = normalizeCdnBase(env.CDN_BASE_URL);
  const githubApiOrigin = normalizeOriginSetting(env.GITHUB_API_ORIGIN, DEFAULT_GITHUB_API_ORIGIN).replace(/\/+$/, '');
  const githubRepo = normalizeRepo(env.GITHUB_REPO);
  const githubSearchQuery = readString(env.GITHUB_SEARCH_QUERY) ?? DEFAULT_GITHUB_SEARCH_QUERY;
  const probeBudget = readNonNegativeNumber(env.PROBE_BUDGET, DEFAULT_PROBE_BUDGET, true);
  const syncIntervalMinutes = readNonNegativeNumber(
    env.SYNC_INTERVAL_MINUTES,
    DEFAULT_SYNC_INTERVAL_MINUTES,
    false,
  );
  const minDate = readMinDate(env.RELEASE_MIN_DATE);
  const issueRaw = readString(env.ISSUE_SEARCH);
  const issueSearch = issueRaw === null ? true : issueRaw !== '0';
  return {
    cdnBase,
    githubApiOrigin,
    githubRepo,
    githubToken: readString(env.GITHUB_TOKEN),
    githubSearchQuery,
    probeBudget,
    effectiveProbeBudget: Math.min(probeBudget, MAX_EFFECTIVE_PROBE_BUDGET),
    syncIntervalMinutes,
    releaseMinDate: minDate.iso,
    releaseMinDateMs: minDate.ms,
    issueSearch,
    siteOrigin: normalizeSiteOrigin(env.SITE_ORIGIN),
  };
}
