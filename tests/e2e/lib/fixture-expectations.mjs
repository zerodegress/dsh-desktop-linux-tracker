import {
  API_PREFIX, appImageFilename, apiDownloadVersionPath, cdnAppImageUrl, cdnFeedUrl,
} from '../../../src/shared/constants.ts';

export const ALPHA = '0.4.0-alpha.1';
export const HIDDEN_SEED = '0.3.0-rc.4.20261218.27';
export const TAG_BUILD = '0.3.0-rc.3';
export const ISSUE_BUILD = '0.3.0-rc.3.20261216.7';
export const PROBE_BUILD = '0.4.0-alpha.1.20261223.1';

export const ALPHA_SHA512 = 'CAFqdnhiWgK2kc3AyopoNbNhp0RpfJhr3eZT35i9WPnNhTOGW0/y5cyw4o7jgvZoKzpeaI7vHujshUgEdvAU4A==';
export const ALPHA_SIZE = 411320769;
export const ALPHA_RELEASE_DATE = '2026-12-23T13:24:42.988Z';
export const FEED_LAST_MODIFIED = '2026-12-23T13:25:10Z';
export const ALPHA_LAST_MODIFIED = '2026-12-23T20:14:08Z';
export const PROBE_LAST_MODIFIED = '2026-12-23T21:00:00Z';
export const HIDDEN_LAST_MODIFIED = '2026-12-18T10:00:00Z';
export const TAG_LAST_MODIFIED = '2026-12-16T10:00:00Z';
export const ISSUE_LAST_MODIFIED = '2026-12-16T11:00:00Z';
export const ALPHA_SIZE_PROBE = 412000000;
export const HIDDEN_SIZE = 352321536;
export const TAG_SIZE = 348966092;
export const ISSUE_SIZE = 349500000;

export const RELEASES = [
  { tag: 'dsh-v0.4.0-alpha.1', version: ALPHA, name: 'DSH 0.4.0-alpha.1', publishedAt: '2026-12-23T13:50:08Z', createdAt: '2026-12-23T13:30:00Z' },
  { tag: 'dsh-v0.3.0-rc.5', version: '0.3.0-rc.5', name: 'DSH 0.3.0-rc.5', publishedAt: '2026-12-21T08:00:00Z', createdAt: '2026-12-21T07:40:00Z' },
  { tag: 'dsh-v0.3.0-rc.4', version: '0.3.0-rc.4', name: 'DSH 0.3.0-rc.4', publishedAt: '2026-12-17T09:00:00Z', createdAt: '2026-12-17T08:30:00Z' },
  { tag: 'dsh-v0.3.0-rc.3', version: '0.3.0-rc.3', name: 'DSH 0.3.0-rc.3', publishedAt: '2026-12-16T09:00:00Z', createdAt: '2026-12-16T08:30:00Z' },
  { tag: 'dsh-v0.3.0-rc.2', version: '0.3.0-rc.2', name: 'DSH 0.3.0-rc.2', publishedAt: '2026-12-12T09:00:00Z', createdAt: '2026-12-12T08:30:00Z' },
  { tag: 'dsh-v0.3.0-rc.1', version: '0.3.0-rc.1', name: 'DSH 0.3.0-rc.1', publishedAt: '2026-12-01T09:00:00Z', createdAt: '2026-12-01T08:30:00Z' },
];

export const RELEASE_MIN_DATE = '2026-12-15T00:00:00.000Z';
export const NIGHTLY_VERSIONS = [PROBE_BUILD, ALPHA, HIDDEN_SEED, ISSUE_BUILD, TAG_BUILD];
export const DEVELOP_VERSIONS = [ALPHA];
export const HIDDEN_BUILD_VERSIONS = [PROBE_BUILD, HIDDEN_SEED, ISSUE_BUILD, TAG_BUILD];
export const ALL_SOURCES = ['feed', 'seed', 'github-tag', 'github-issue', 'probe'];
export const SOURCE_BY_VERSION = {
  [ALPHA]: ['feed'],
  [HIDDEN_SEED]: ['seed'],
  [TAG_BUILD]: ['github-tag'],
  [ISSUE_BUILD]: ['github-issue'],
  [PROBE_BUILD]: ['probe'],
};

export const HIDDEN_GITHUB = {
  [ALPHA]: { tag: 'dsh-v0.4.0-alpha.1', exact: true, publishedAt: '2026-12-23T13:50:08Z' },
  [HIDDEN_SEED]: { tag: 'dsh-v0.3.0-rc.4', exact: false, publishedAt: '2026-12-17T09:00:00Z' },
  [TAG_BUILD]: { tag: 'dsh-v0.3.0-rc.3', exact: true, publishedAt: '2026-12-16T09:00:00Z' },
  [ISSUE_BUILD]: { tag: 'dsh-v0.3.0-rc.3', exact: false, publishedAt: '2026-12-16T09:00:00Z' },
  [PROBE_BUILD]: { tag: 'dsh-v0.4.0-alpha.1', exact: false, publishedAt: '2026-12-23T13:50:08Z' },
};

export const BUILD_SIZE = {
  [ALPHA]: ALPHA_SIZE,
  [HIDDEN_SEED]: HIDDEN_SIZE,
  [TAG_BUILD]: TAG_SIZE,
  [ISSUE_BUILD]: ISSUE_SIZE,
  [PROBE_BUILD]: ALPHA_SIZE_PROBE,
};

export const BUILD_LAST_MODIFIED = {
  [ALPHA]: ALPHA_LAST_MODIFIED,
  [HIDDEN_SEED]: HIDDEN_LAST_MODIFIED,
  [TAG_BUILD]: TAG_LAST_MODIFIED,
  [ISSUE_BUILD]: ISSUE_LAST_MODIFIED,
  [PROBE_BUILD]: PROBE_LAST_MODIFIED,
};

export const DATED_CANDIDATE_RELEASES = [
  { version: ALPHA, dates: ['20261223', '20261224'] },
  { version: '0.3.0-rc.5', dates: ['20261221', '20261222'] },
];

export function feedUrls(mock) {
  return {
    nightly: cdnFeedUrl(mock.cdnBase, 'nightly'),
    develop: cdnFeedUrl(mock.cdnBase, 'develop'),
    stable: cdnFeedUrl(mock.cdnBase, 'stable'),
  };
}

export function buildUrl(mock, channel, version) {
  return cdnAppImageUrl(mock.cdnBase, channel, version);
}

export function downloadApiUrl(origin, channel, version) {
  return `${origin}${apiDownloadVersionPath(channel, version)}`;
}

export function channelApiUrl(origin, channel) {
  return `${origin}${API_PREFIX}/${channel}`;
}

export function latestApiUrl(origin, channel) {
  return `${origin}${API_PREFIX}/${channel}/latest`;
}

export function downloadLatestApiUrl(origin, channel) {
  return `${origin}${API_PREFIX}/${channel}/download/latest`;
}

export function versionsApiUrl(origin, channel) {
  return `${origin}${API_PREFIX}/${channel}/versions`;
}

export const OVERVIEW_PATH = `${API_PREFIX}/overview`;
export const HEALTH_PATH = '/v1/health';
export const GITHUB_RELEASES_PATH = '/v1/github/releases';

export function expectedProbeQueue(mock) {
  const queue = [];
  const push = (channel, version, source, expectFound) => {
    const url = cdnAppImageUrl(mock.cdnBase, channel, version);
    queue.push({
      channel,
      version,
      source,
      expectFound,
      url,
      path: new URL(url).pathname,
      filename: appImageFilename(version),
    });
  };

  for (const channel of ['nightly', 'develop']) {
    push(channel, HIDDEN_SEED, 'seed', channel === 'nightly');
  }

  for (const release of RELEASES) {
    if (Date.parse(release.publishedAt) < Date.parse(RELEASE_MIN_DATE)) continue;
    for (const channel of ['nightly', 'develop']) {
      if (release.version === ALPHA) continue;
      push(channel, release.version, 'github-tag', release.version === TAG_BUILD && channel === 'nightly');
    }
  }

  push('nightly', ISSUE_BUILD, 'github-issue', true);

  for (const release of DATED_CANDIDATE_RELEASES) {
    for (const date of release.dates) {
      for (let run = 1; run <= 30; run += 1) {
        for (const suffix of ['', '.1']) {
          for (const channel of ['nightly', 'develop']) {
            const version = `${release.version}.${date}.${run}${suffix}`;
            push(channel, version, 'probe', channel === 'nightly' && version === PROBE_BUILD);
          }
        }
      }
    }
  }

  return queue;
}
