import { VERSION_PATTERN, cdnAppImageUrl } from '../shared/constants';
import type { Channel } from '../shared/types';
import { stripTrailingSlashes } from './util';

function hasSpaceOrControlChar(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x20 || code === 0x7f) return true;
  }
  return false;
}

export function isInsideCdnUrl(candidate: string, base: string): boolean {
  if (typeof candidate !== 'string' || candidate === '') return false;
  const rawBase = stripTrailingSlashes(base.trim());
  if (rawBase === '') return false;
  const prefix = `${rawBase}/`;
  if (!candidate.startsWith(prefix)) return false;
  if (hasSpaceOrControlChar(candidate)) return false;
  try {
    const url = new URL(candidate);
    const baseUrl = new URL(prefix);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
    if (url.origin !== baseUrl.origin) return false;
    if (url.username !== '' || url.password !== '') return false;
    if (!url.pathname.startsWith(baseUrl.pathname)) return false;
    return true;
  } catch {
    return false;
  }
}

export interface RedirectableBuild {
  channel: Channel;
  version: string;
  url: string;
}

export function safeBuildLocation(build: RedirectableBuild, base: string): string | null {
  if (isInsideCdnUrl(build.url, base)) return build.url;
  if (VERSION_PATTERN.test(build.version)) {
    const constructed = cdnAppImageUrl(base, build.channel, build.version);
    if (isInsideCdnUrl(constructed, base)) return constructed;
  }
  return null;
}
