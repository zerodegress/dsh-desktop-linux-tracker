import { describe, expect, it } from 'vitest';

import {
  API_PREFIX,
  APPIMAGE_URL_PATTERN,
  CHANNEL_ALIASES,
  CHANNELS,
  DEFAULT_CDN_BASE_URL,
  PROBE_MIN_RELEASE_DATE,
  SEED_BUILDS,
  TRACKED_CHANNELS,
  UNAVAILABLE_CHANNELS,
  VERSION_PATTERN,
  apiDownloadVersionPath,
  cdnAppImageUrl,
  cdnFeedUrl,
} from '../../src/shared/constants';

describe('shared contract constants', () => {
  it('exposes the contract API prefix, channels and aliases', () => {
    expect(API_PREFIX).toBe('/v1/dsh-desktop/linux-x86_64/appimage');
    expect(CHANNELS).toEqual(['nightly', 'develop']);
    expect(TRACKED_CHANNELS).toEqual(['nightly', 'develop', 'stable']);
    expect(CHANNEL_ALIASES).toEqual({ nightly: 'nightly', develop: 'develop', dev: 'develop' });
    expect(UNAVAILABLE_CHANNELS).toContain('stable');
  });

  it('keeps probe and seed constants aligned with the contract', () => {
    expect(PROBE_MIN_RELEASE_DATE).toBe('2026-12-15T00:00:00.000Z');
    expect(SEED_BUILDS).toContainEqual(expect.objectContaining({ channel: 'nightly', version: '0.3.0-rc.4.20261218.27' }));
  });
});

describe('shared URL helpers', () => {
  it('builds official CDN feed and AppImage URLs', () => {
    expect(DEFAULT_CDN_BASE_URL).toBe('https://download.deepseek.com/dsh-desk');
    expect(cdnFeedUrl(DEFAULT_CDN_BASE_URL, 'nightly')).toBe(
      'https://download.deepseek.com/dsh-desk/feeds/linux-x64/nightly-linux.yml',
    );
    expect(cdnFeedUrl(DEFAULT_CDN_BASE_URL, 'develop')).toBe(
      'https://download.deepseek.com/dsh-desk/feeds/linux-x64/develop-linux.yml',
    );
    expect(cdnFeedUrl(DEFAULT_CDN_BASE_URL, 'stable')).toBe(
      'https://download.deepseek.com/dsh-desk/feeds/linux-x64/stable-linux.yml',
    );
    expect(cdnAppImageUrl(DEFAULT_CDN_BASE_URL, 'nightly', '0.4.0-alpha.1')).toBe(
      'https://download.deepseek.com/dsh-desk/bin/linux-x64/deepseek-harness-0.4.0-alpha.1-linux-x86_64.AppImage',
    );
    expect(cdnAppImageUrl(`${DEFAULT_CDN_BASE_URL}/`, 'develop', '0.4.0-alpha.1')).toBe(
      'https://download.deepseek.com/dsh-desk/bin/linux-x64/develop/deepseek-harness-0.4.0-alpha.1-linux-x86_64.AppImage',
    );
  });

  it('builds API paths without accepting channel aliases as canonical names', () => {
    expect(apiDownloadVersionPath('nightly', '0.4.0-alpha.1')).toBe(
      '/v1/dsh-desktop/linux-x86_64/appimage/nightly/download/0.4.0-alpha.1',
    );
    expect(apiDownloadVersionPath('develop', '1.0.0+build.7')).toBe(
      '/v1/dsh-desktop/linux-x86_64/appimage/develop/download/1.0.0%2Bbuild.7',
    );
  });
});

describe('version and URL patterns', () => {
  it('accepts semver-like versions and rejects path traversal', () => {
    expect(VERSION_PATTERN.test('0.4.0-alpha.1')).toBe(true);
    expect(VERSION_PATTERN.test('0.3.0-rc.4.20261218.27')).toBe(true);
    expect(VERSION_PATTERN.test('../etc/passwd')).toBe(false);
    expect(VERSION_PATTERN.test('0.4.0/../../secret')).toBe(false);
    expect(VERSION_PATTERN.test('')).toBe(false);
  });

  it('extracts official CDN AppImage URLs from issue text', () => {
    const text = [
      'Nightly build: https://download.deepseek.com/dsh-desk/bin/linux-x64/deepseek-harness-0.3.0-rc.4.20261218.27-linux-x86_64.AppImage',
      'Develop build: https://download.deepseek.com/dsh-desk/bin/linux-x64/develop/deepseek-harness-0.4.0-alpha.1-linux-x86_64.AppImage',
    ].join('\n');
    const found = [...text.matchAll(APPIMAGE_URL_PATTERN)];
    expect(found).toHaveLength(2);
    expect(found[0][2]).toBe('0.3.0-rc.4.20261218.27');
    expect(found[0][1]).toBeUndefined();
    expect(found[1][2]).toBe('0.4.0-alpha.1');
    expect(found[1][1]).toBe('develop/');
  });
});
