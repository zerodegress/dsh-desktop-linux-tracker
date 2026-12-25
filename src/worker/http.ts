import type { ErrorCode, ErrorResponse } from '../shared/api';
import type { Channel } from '../shared/types';

export const CORS_HEADERS: Readonly<Record<string, string>> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Expose-Headers': 'Location, X-Tracker-Version, X-Tracker-Channel',
  'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
  'Access-Control-Allow-Headers': 'Accept, Content-Type',
  'X-Content-Type-Options': 'nosniff',
};

export const JSON_CONTENT_TYPE = 'application/json; charset=utf-8';
export const TEXT_CONTENT_TYPE = 'text/plain; charset=utf-8';
export const CACHE_PUBLIC = 'public, max-age=60, stale-while-revalidate=300';
export const CACHE_REDIRECT = 'public, max-age=60';
export const CACHE_NO_STORE = 'no-store';

function applyCors(headers: Headers): void {
  for (const [name, value] of Object.entries(CORS_HEADERS)) headers.set(name, value);
}

function setExtras(headers: Headers, extras: Record<string, string> | undefined): void {
  if (!extras) return;
  for (const [name, value] of Object.entries(extras)) headers.set(name, value);
}

export interface JsonResponseOptions {
  status?: number;
  cache?: string;
  headers?: Record<string, string>;
  cors?: boolean;
}

export function jsonResponse(body: unknown, options: JsonResponseOptions = {}): Response {
  const headers = new Headers();
  if (options.cors !== false) applyCors(headers);
  headers.set('Content-Type', JSON_CONTENT_TYPE);
  headers.set('Cache-Control', options.cache ?? CACHE_PUBLIC);
  setExtras(headers, options.headers);
  return new Response(JSON.stringify(body), { status: options.status ?? 200, headers });
}

export interface ErrorResponseOptions {
  valid_channels?: string[];
  headers?: Record<string, string>;
  cache?: string;
}

export function errorResponse(status: number, code: ErrorCode, message: string, options: ErrorResponseOptions = {}): Response {
  const payload: ErrorResponse = { error: { code, message } };
  if (options.valid_channels !== undefined) payload.error.valid_channels = options.valid_channels;
  return jsonResponse(payload, {
    status,
    cache: options.cache ?? CACHE_NO_STORE,
    headers: options.headers,
  });
}

export function textResponse(text: string, options: { status?: number; cache?: string } = {}): Response {
  const headers = new Headers();
  applyCors(headers);
  headers.set('Content-Type', TEXT_CONTENT_TYPE);
  headers.set('Cache-Control', options.cache ?? CACHE_PUBLIC);
  return new Response(text, { status: options.status ?? 200, headers });
}

export function redirectResponse(location: string, version: string, channel: Channel): Response {
  const headers = new Headers();
  applyCors(headers);
  headers.set('Location', location);
  headers.set('X-Tracker-Version', version);
  headers.set('X-Tracker-Channel', channel);
  headers.set('Cache-Control', CACHE_REDIRECT);
  return new Response(null, { status: 302, headers });
}

export function emptyResponse(status: number): Response {
  const headers = new Headers();
  applyCors(headers);
  return new Response(null, { status, headers });
}

export function stripBody(response: Response): Response {
  return new Response(null, { status: response.status, statusText: response.statusText, headers: new Headers(response.headers) });
}

export function jsonErrorResponse(status: number, code: ErrorCode, message: string): Response {
  const payload: ErrorResponse = { error: { code, message } };
  return jsonResponse(payload, { status, cache: CACHE_NO_STORE, cors: false });
}
