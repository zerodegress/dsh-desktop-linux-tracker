import { API_PREFIX, CHANNEL_ALIASES, UNAVAILABLE_CHANNELS, VERSION_PATTERN } from '../shared/constants';
import type { ErrorCode } from '../shared/api';
import type { Channel, TrackerState } from '../shared/types';
import type { Env, WorkerConfig, WorkerContext, WorkerDeps } from './env';
import { resolveConfig } from './env';
import {
  CACHE_NO_STORE,
  emptyResponse,
  errorResponse,
  jsonErrorResponse,
  jsonResponse,
  redirectResponse,
  stripBody,
  textResponse,
} from './http';
import { loadState, resetMemoryState } from './state';
import { resetInflightSync, syncTracker } from './sync';
import { safeBuildLocation } from './url';
import {
  buildChannelView,
  buildFeedsResponse,
  buildHealthResponse,
  buildLatestResponse,
  buildOverviewResponse,
  buildReleasesResponse,
  buildVersionsResponse,
  resolveLatestBuild,
  resolveOrigin,
} from './views';

type Route =
  | { kind: 'overview' }
  | { kind: 'feeds' }
  | { kind: 'github' }
  | { kind: 'health' }
  | { kind: 'channel'; channelRaw: string }
  | { kind: 'latest'; channelRaw: string }
  | { kind: 'versions'; channelRaw: string }
  | { kind: 'download-latest'; channelRaw: string }
  | { kind: 'download-version'; channelRaw: string; versionRaw: string };

type ChannelResolution =
  | { ok: true; channel: Channel }
  | { ok: false; status: number; code: ErrorCode; message: string; valid_channels?: string[] };

interface StateContext {
  state: TrackerState;
  source: 'kv' | 'memory';
  origin: string;
}

type StateLoadOutcome = { ok: true; context: StateContext } | { ok: false; response: Response };

function matchRoute(pathname: string): Route | null {
  if (pathname === '/v1/health') return { kind: 'health' };
  if (pathname === '/v1/github/releases') return { kind: 'github' };
  if (pathname === API_PREFIX) return { kind: 'overview' };
  if (pathname === `${API_PREFIX}/overview`) return { kind: 'overview' };
  if (!pathname.startsWith(`${API_PREFIX}/`)) return null;
  const segments = pathname.slice(API_PREFIX.length + 1).split('/');
  if (segments.some((segment) => segment === '')) return null;
  if (segments.length === 1) {
    const [first] = segments;
    if (first === 'feeds') return { kind: 'feeds' };
    if (first === 'github') return { kind: 'github' };
    if (first === 'overview') return { kind: 'overview' };
    return { kind: 'channel', channelRaw: first };
  }
  if (segments.length === 2) {
    const [channelRaw, second] = segments;
    if (second === 'latest') return { kind: 'latest', channelRaw };
    if (second === 'versions') return { kind: 'versions', channelRaw };
    return null;
  }
  if (segments.length === 3) {
    const [channelRaw, download, versionRaw] = segments;
    if (download !== 'download') return null;
    if (versionRaw === 'latest') return { kind: 'download-latest', channelRaw };
    return { kind: 'download-version', channelRaw, versionRaw };
  }
  return null;
}

function resolveChannel(raw: string): ChannelResolution {
  const canonical: Channel | undefined = CHANNEL_ALIASES[raw];
  if (canonical !== undefined) return { ok: true, channel: canonical };
  if (UNAVAILABLE_CHANNELS.includes(raw)) {
    const message = raw === 'stable'
      ? 'stable 渠道尚未在官方 CDN 发布（feed 为 404）'
      : `${raw} 渠道尚未在官方 CDN 发布`;
    return { ok: false, status: 404, code: 'channel_unavailable', message };
  }
  return {
    ok: false,
    status: 404,
    code: 'unknown_channel',
    message: `未知渠道 ${raw}；可用渠道：nightly, develop, dev`,
    valid_channels: ['nightly', 'develop', 'dev'],
  };
}

function isStale(state: TrackerState, now: Date, cfg: WorkerConfig): boolean {
  if (cfg.syncIntervalMinutes <= 0) return true;
  const updatedMs = Date.parse(state.updated_at);
  if (!Number.isFinite(updatedMs)) return true;
  return now.getTime() - updatedMs > cfg.syncIntervalMinutes * 60_000;
}

async function loadStateForRequest(
  request: Request,
  env: Env,
  ctx: WorkerContext,
  cfg: WorkerConfig,
  now: Date,
  deps: WorkerDeps,
): Promise<StateLoadOutcome> {
  const nowIso = now.toISOString();
  const initial = await loadState(env, cfg, nowIso);
  if (initial.state !== null) {
    if (isStale(initial.state, now, cfg)) {
      const refresh = syncTracker(env, ctx, 'request', now, deps).catch(() => undefined);
      try {
        ctx.waitUntil(refresh);
      } catch {
        await refresh;
      }
    }
    return {
      ok: true,
      context: { state: initial.state, source: initial.source, origin: resolveOrigin(cfg, request.url) },
    };
  }
  try {
    await syncTracker(env, ctx, 'request', now, deps);
  } catch {
    return { ok: false, response: errorResponse(503, 'upstream_unavailable', '上游数据暂不可用，请稍后重试') };
  }
  const reloaded = await loadState(env, cfg, nowIso);
  if (reloaded.state === null) {
    return { ok: false, response: errorResponse(503, 'upstream_unavailable', '上游数据暂不可用，请稍后重试') };
  }
  return {
    ok: true,
    context: { state: reloaded.state, source: reloaded.source, origin: resolveOrigin(cfg, request.url) },
  };
}

function requireChannel(channel: Channel | null): Channel {
  if (channel === null) throw new Error('channel was not resolved');
  return channel;
}

function latestResponse(
  state: TrackerState,
  channel: Channel,
  origin: string,
  url: URL,
  request: Request,
): Response {
  const rawFormat = url.searchParams.get('format');
  if (rawFormat !== null && rawFormat !== '' && rawFormat !== 'json' && rawFormat !== 'text') {
    return errorResponse(400, 'invalid_format', 'format 只能是 json 或 text');
  }
  const accept = (request.headers.get('accept') ?? '').toLowerCase();
  const wantsJson = rawFormat === 'json' || (rawFormat !== 'text' && accept.includes('application/json'));
  if (wantsJson) {
    const payload = buildLatestResponse(state, channel, origin);
    if (payload === null) return errorResponse(404, 'build_not_found', `${channel} 渠道暂无可用构建`);
    return jsonResponse(payload);
  }
  const latest = resolveLatestBuild(state, channel);
  if (latest === null) return errorResponse(404, 'build_not_found', `${channel} 渠道暂无可用构建`);
  return textResponse(`${latest.version}\n`);
}

function downloadLatestResponse(state: TrackerState, channel: Channel, cfg: WorkerConfig): Response {
  const latest = resolveLatestBuild(state, channel);
  if (latest === null) return errorResponse(404, 'build_not_found', `${channel} 渠道暂无可用构建`);
  const location = safeBuildLocation(latest, cfg.cdnBase);
  if (location === null) return errorResponse(500, 'internal_error', '构建下载地址不安全，已拒绝重定向');
  return redirectResponse(location, latest.version, channel);
}

function downloadVersionResponse(state: TrackerState, channel: Channel, cfg: WorkerConfig, versionRaw: string): Response {
  let version: string;
  try {
    version = decodeURIComponent(versionRaw);
  } catch {
    return errorResponse(400, 'invalid_version', '版本号无法解码');
  }
  if (!VERSION_PATTERN.test(version)) return errorResponse(400, 'invalid_version', '版本号格式无效');
  if (version === 'latest') return errorResponse(400, 'invalid_version', 'latest 请使用 /download/latest');
  const build = state.builds.find((item) => item.channel === channel && item.version === version);
  if (build === undefined) {
    const other: Channel = channel === 'nightly' ? 'develop' : 'nightly';
    const otherHasIt = state.builds.some((item) => item.channel === other && item.version === version);
    const message = otherHasIt
      ? `版本 ${version} 未在 ${channel} 渠道追踪；该版本存在于 ${other} 渠道，不会跨渠道重定向`
      : `版本 ${version} 未在 ${channel} 渠道追踪`;
    return errorResponse(404, 'version_not_found', message);
  }
  if (build.verification.status === 'missing') {
    return errorResponse(404, 'version_unavailable', `版本 ${version} 在 ${channel} 渠道的 CDN 上不可用`);
  }
  const location = safeBuildLocation(build, cfg.cdnBase);
  if (location === null) return errorResponse(500, 'internal_error', '构建下载地址不安全，已拒绝重定向');
  return redirectResponse(location, build.version, channel);
}

function buildRouteResponse(
  route: Route,
  request: Request,
  url: URL,
  cfg: WorkerConfig,
  context: StateContext,
  channel: Channel | null,
  nowIso: string,
): Response {
  const { state, source, origin } = context;
  switch (route.kind) {
    case 'overview':
      return jsonResponse(buildOverviewResponse(state, source, cfg, nowIso, origin));
    case 'feeds':
      return jsonResponse(buildFeedsResponse(state));
    case 'github':
      return jsonResponse(buildReleasesResponse(state, cfg, origin));
    case 'health':
      return jsonResponse(buildHealthResponse(state, nowIso), { cache: CACHE_NO_STORE });
    case 'channel':
      return jsonResponse(buildChannelView(state, requireChannel(channel), origin));
    case 'versions':
      return jsonResponse(buildVersionsResponse(state, requireChannel(channel), origin));
    case 'latest':
      return latestResponse(state, requireChannel(channel), origin, url, request);
    case 'download-latest':
      return downloadLatestResponse(state, requireChannel(channel), cfg);
    case 'download-version':
      return downloadVersionResponse(state, requireChannel(channel), cfg, route.versionRaw);
    default:
      return errorResponse(404, 'not_found', '未找到对应的 API 路由');
  }
}

async function handleV1(
  request: Request,
  url: URL,
  env: Env,
  ctx: WorkerContext,
  deps: WorkerDeps,
): Promise<Response> {
  const method = request.method.toUpperCase();
  if (method === 'OPTIONS') return emptyResponse(204);
  const head = method === 'HEAD';
  const route = matchRoute(url.pathname);
  if (route === null) {
    const notFound = errorResponse(404, 'not_found', '未找到对应的 API 路由');
    return head ? stripBody(notFound) : notFound;
  }
  if (method !== 'GET' && method !== 'HEAD') {
    return errorResponse(405, 'method_not_allowed', `不支持的 HTTP 方法 ${method}`, {
      headers: { Allow: 'GET, HEAD, OPTIONS' },
    });
  }

  const cfg = resolveConfig(env);
  const now = deps.now ? deps.now() : new Date();
  const nowIso = now.toISOString();
  let channel: Channel | null = null;
  if (route.kind !== 'overview' && route.kind !== 'feeds' && route.kind !== 'github' && route.kind !== 'health') {
    const resolution = resolveChannel(route.channelRaw);
    if (!resolution.ok) {
      const response = errorResponse(resolution.status, resolution.code, resolution.message, {
        valid_channels: resolution.valid_channels,
      });
      return head ? stripBody(response) : response;
    }
    channel = resolution.channel;
  }

  const outcome = await loadStateForRequest(request, env, ctx, cfg, now, deps);
  if (!outcome.ok) return head ? stripBody(outcome.response) : outcome.response;
  const response = buildRouteResponse(route, request, url, cfg, outcome.context, channel, nowIso);
  return head ? stripBody(response) : response;
}

export async function handleRequest(
  request: Request,
  env: Env,
  ctx: WorkerContext,
  deps: WorkerDeps = {},
): Promise<Response> {
  let url: URL;
  try {
    url = new URL(request.url);
  } catch {
    return jsonErrorResponse(500, 'internal_error', '无效的请求 URL');
  }
  const isV1 = url.pathname === '/v1' || url.pathname.startsWith('/v1/');
  if (!isV1) {
    if (env.ASSETS !== undefined) {
      try {
        return await env.ASSETS.fetch(request);
      } catch {
        return jsonErrorResponse(500, 'internal_error', '静态资源服务不可用');
      }
    }
    const notFound = jsonErrorResponse(404, 'not_found', '资源不存在');
    return request.method.toUpperCase() === 'HEAD' ? stripBody(notFound) : notFound;
  }
  try {
    return await handleV1(request, url, env, ctx, deps);
  } catch {
    const failure = errorResponse(500, 'internal_error', '服务内部错误');
    return request.method.toUpperCase() === 'HEAD' ? stripBody(failure) : failure;
  }
}

export async function handleScheduled(env: Env, ctx: WorkerContext, deps: WorkerDeps = {}): Promise<void> {
  let task: Promise<void> = Promise.resolve();
  try {
    const now = deps.now ? deps.now() : new Date();
    task = syncTracker(env, ctx, 'scheduled', now, deps).then(
      () => undefined,
      () => undefined,
    );
    ctx.waitUntil(task);
  } catch {
    await task;
  }
}

export interface WorkerExportedHandler {
  fetch(request: Request, env: Env, ctx: WorkerContext): Promise<Response>;
  scheduled(controller: unknown, env: Env, ctx: WorkerContext): Promise<void>;
}

const worker: WorkerExportedHandler = {
  fetch(request, env, ctx) {
    return handleRequest(request, env, ctx);
  },
  async scheduled(_controller, env, ctx) {
    await handleScheduled(env, ctx);
  },
};

export function resetWorkerRuntimeForTests(): void {
  resetInflightSync();
  resetMemoryState();
}

export default worker;

export { syncTracker };
export type { Env, FetchLike, WorkerConfig, WorkerContext, WorkerDeps } from './env';
export type { SyncTrigger } from './sync';
