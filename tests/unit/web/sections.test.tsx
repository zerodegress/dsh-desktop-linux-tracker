import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type {
  BuildView,
  ChannelView,
  GithubReleaseView,
  OverviewResponse,
} from '../../../src/shared/api';
import type { Channel, FeedView, TrackedChannel } from '../../../src/shared/types';
import {
  ChannelsSection,
  ErrorPanel,
  GithubReleasesSection,
  Hero,
  HiddenBuildsSection,
  HistorySection,
  LoadingPanel,
  SiteFooter,
  SourcesSection,
} from '../../../src/web/components/sections';

const ORIGIN = 'https://tracker.example';
const ALPHA = '0.4.0-alpha.1';
const HIDDEN = '0.3.0-rc.4.20261218.27';

function makeBuild(channel: Channel, version: string, overrides: Partial<BuildView> = {}): BuildView {
  const kind = version === ALPHA ? '0.4.0-alpha.1' : version;
  const dir = channel === 'develop' ? 'develop/' : '';
  return {
    channel,
    version,
    filename: `deepseek-harness-${kind}-linux-x86_64.AppImage`,
    url: `https://download.deepseek.com/dsh-desk/bin/linux-x64/${dir}deepseek-harness-${kind}-linux-x86_64.AppImage`,
    download_url: `${ORIGIN}/v1/dsh-desktop/linux-x86_64/appimage/${channel}/download/${version}`,
    size: 411320769,
    sha512: 'CAFqdnhiWgK2kc3AyopoNbNhp0RpfJhr3eZT35i9WPnNhTOGW0/y5cyw4o7jgvZoKzpeaI7vHujshUgEdvAU4A==',
    release_date: '2026-12-23T13:24:42.988Z',
    staging_percentage: 100,
    feed_state: 'current',
    sources: ['feed'],
    verification: {
      status: 'available',
      http_status: 200,
      checked_at: '2026-12-25T02:00:00.000Z',
      last_modified: '2026-12-23T20:14:08.000Z',
      etag: '"etag"',
    },
    first_seen_at: '2026-12-23T20:30:00.000Z',
    last_seen_at: '2026-12-25T02:00:00.000Z',
    github: version === ALPHA
      ? {
          tag: `dsh-v${version}`,
          release_url: `https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v${version}`,
          published_at: '2026-12-23T13:50:08.000Z',
          prerelease: true,
          exact: true,
        }
      : null,
    mirrors: [],
    ...overrides,
  };
}

function makeFeed(channel: TrackedChannel, overrides: Partial<FeedView> = {}): FeedView {
  return {
    channel,
    url: `https://download.deepseek.com/dsh-desk/feeds/linux-x64/${channel}-linux.yml`,
    status: channel === 'stable' ? 'missing' : 'ok',
    http_status: channel === 'stable' ? 404 : 200,
    version: channel === 'stable' ? null : ALPHA,
    release_date: channel === 'stable' ? null : '2026-12-23T13:24:42.988Z',
    staging_percentage: channel === 'stable' ? null : 100,
    fetched_at: '2026-12-25T02:00:00.000Z',
    last_modified: channel === 'stable' ? null : '2026-12-23T14:30:35.000Z',
    etag: channel === 'stable' ? null : '"feed-etag"',
    files: [],
    error: null,
    ...overrides,
  };
}

function makeChannel(channel: Channel, versions: BuildView[]): ChannelView {
  const latest = versions[0] ?? null;
  return {
    channel,
    latest,
    feed: makeFeed(channel),
    versions,
    count: versions.length,
    api: {
      latest: `${ORIGIN}/v1/dsh-desktop/linux-x86_64/appimage/${channel}/latest`,
      latest_json: `${ORIGIN}/v1/dsh-desktop/linux-x86_64/appimage/${channel}/latest?format=json`,
      download_latest: `${ORIGIN}/v1/dsh-desktop/linux-x86_64/appimage/${channel}/download/latest`,
      download_version: `${ORIGIN}/v1/dsh-desktop/linux-x86_64/appimage/${channel}/download/{version}`,
      versions: `${ORIGIN}/v1/dsh-desktop/linux-x86_64/appimage/${channel}/versions`,
      channel: `${ORIGIN}/v1/dsh-desktop/linux-x86_64/appimage/${channel}`,
    },
  };
}

function makeRelease(overrides: Partial<GithubReleaseView> & { tag: string; version: string }): GithubReleaseView {
  return {
    name: `DSH ${overrides.version}`,
    prerelease: true,
    draft: false,
    published_at: '2026-12-23T13:50:08.000Z',
    created_at: '2026-12-23T13:30:00.000Z',
    html_url: `https://github.com/deepseek-ai/deepseek-harness/releases/tag/${overrides.tag}`,
    assets_count: 0,
    cdn_builds: [],
    dated_builds: [],
    linux_appimage: false,
    feed_referenced: false,
    lag_hours: null,
    ...overrides,
  };
}

function makeOverview(): OverviewResponse {
  const nightlyAlpha = makeBuild('nightly', ALPHA);
  const nightlyHidden = makeBuild('nightly', HIDDEN, {
    feed_state: 'never-referenced',
    sources: ['seed', 'github-issue'],
    release_date: null,
    staging_percentage: null,
    sha512: null,
    github: {
      tag: 'dsh-v0.3.0-rc.4',
      release_url: 'https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.3.0-rc.4',
      published_at: '2026-12-17T09:00:00.000Z',
      prerelease: true,
      exact: false,
    },
  });
  const developAlpha = makeBuild('develop', ALPHA, {
    mirrors: [{ channel: 'nightly', url: nightlyAlpha.url, download_url: nightlyAlpha.download_url }],
  });
  const nightly = makeChannel('nightly', [nightlyAlpha, nightlyHidden]);
  const develop = makeChannel('develop', [developAlpha]);
  const alphaRelease = makeRelease({
    tag: `dsh-v${ALPHA}`,
    version: ALPHA,
    linux_appimage: true,
    feed_referenced: true,
    lag_hours: 6.4,
    cdn_builds: [
      {
        channel: 'nightly',
        version: ALPHA,
        feed_state: 'current',
        status: 'available',
        url: nightlyAlpha.url,
        download_url: nightlyAlpha.download_url,
        size: nightlyAlpha.size,
        last_modified: nightlyAlpha.verification.last_modified,
      },
      {
        channel: 'develop',
        version: ALPHA,
        feed_state: 'current',
        status: 'available',
        url: developAlpha.url,
        download_url: developAlpha.download_url,
        size: developAlpha.size,
        last_modified: developAlpha.verification.last_modified,
      },
    ],
  });
  const rc5Release = makeRelease({ tag: 'dsh-v0.3.0-rc.5', version: '0.3.0-rc.5' });
  return {
    site: {
      name: 'DSH Linux Tracker',
      unofficial: true,
      disclaimer: '本站为非官方社区项目，与 DeepSeek 官方无任何关联；安装包均直接来自官方 CDN，本站不镜像、不分发二进制文件。',
      disclaimer_en: 'Unofficial community project; not affiliated with DeepSeek.',
      upstream_site: 'https://www.deepseek.com/harness',
      upstream_repo: 'https://github.com/deepseek-ai/deepseek-harness',
    },
    generated_at: '2026-12-25T02:10:00.000Z',
    state_updated_at: '2026-12-25T02:00:00.000Z',
    channels: { nightly, develop },
    feeds: {
      nightly: makeFeed('nightly'),
      develop: makeFeed('develop'),
      stable: makeFeed('stable'),
    },
    builds: [nightlyAlpha, nightlyHidden, developAlpha],
    hidden_builds: [nightlyHidden],
    github: {
      fetched_at: '2026-12-25T02:00:00.000Z',
      repo: 'deepseek-ai/deepseek-harness',
      releases: [alphaRelease, rc5Release],
    },
    stats: {
      total_builds: 3,
      hidden_builds: 1,
      releases: 2,
      releases_with_linux_appimage: 1,
      latest_nightly: ALPHA,
      latest_develop: ALPHA,
      hidden_versions: [HIDDEN],
      stored_source: 'kv',
    },
    sync: {
      started_at: '2026-12-25T02:00:00.000Z',
      finished_at: '2026-12-25T02:00:05.000Z',
      trigger: 'scheduled',
      feeds: [
        { channel: 'nightly', status: 'ok', version: ALPHA },
        { channel: 'develop', status: 'ok', version: ALPHA },
        { channel: 'stable', status: 'missing', version: null },
      ],
      github: { ok: true, releases: 2, error: null },
      probes: { attempted: 20, found: 1, budget: 20 },
      new_versions: [HIDDEN],
      missing_versions: [],
      errors: [],
    },
    api: {
      base: `${ORIGIN}/v1/dsh-desktop/linux-x86_64/appimage`,
      overview: `${ORIGIN}/v1/dsh-desktop/linux-x86_64/appimage/overview`,
      latest: `${ORIGIN}/v1/dsh-desktop/linux-x86_64/appimage/{channel}/latest`,
      download_latest: `${ORIGIN}/v1/dsh-desktop/linux-x86_64/appimage/{channel}/download/latest`,
      download_version: `${ORIGIN}/v1/dsh-desktop/linux-x86_64/appimage/{channel}/download/{version}`,
      versions: `${ORIGIN}/v1/dsh-desktop/linux-x86_64/appimage/{channel}/versions`,
      github: `${ORIGIN}/v1/dsh-desktop/linux-x86_64/appimage/github`,
      health: `${ORIGIN}/v1/health`,
    },
  };
}

describe('frontend sections render', () => {
  const data = makeOverview();

  it('renders the hero with headline, platform note and offline-only links', () => {
    const html = renderToStaticMarkup(<Hero data={data} origin={ORIGIN} />);
    expect(html).toContain('data-testid="hero"');
    expect(html).toContain('DeepSeek Harness');
    expect(html).toContain('Linux 构建追踪');
    expect(html).toContain('Linux x86_64 · AppImage');
    expect(html).toContain('非官方');
    expect(html).toContain('https://www.deepseek.com/harness');
    expect(html).toContain('https://github.com/deepseek-ai/deepseek-harness');
    expect(html).not.toMatch(/src="https?:/);
  });

  it('renders both channel cards with versions, sha and download endpoints', () => {
    const html = renderToStaticMarkup(<ChannelsSection channels={data.channels} />);
    expect(html).toContain('data-testid="channel-nightly"');
    expect(html).toContain('data-testid="channel-develop"');
    expect(html).toContain(ALPHA);
    expect(html).toContain('data-testid="sha512-nightly"');
    expect(html).toContain('data-testid="sha512-develop"');
    expect(html).toContain('data-testid="download-latest-nightly"');
    expect(html).toContain('href="/v1/dsh-desktop/linux-x86_64/appimage/nightly/download/latest"');
    expect(html).toContain('data-testid="download-latest-develop"');
    expect(html).toContain('href="/v1/dsh-desktop/linux-x86_64/appimage/develop/download/latest"');
    expect(html).toContain('下载 Nightly');
    expect(html).toContain('下载 Develop');
    expect(html).not.toContain('data-testid="api-docs"');
  });

  it('renders history with hidden build and old-version download redirect', () => {
    const html = renderToStaticMarkup(<HistorySection channels={data.channels} />);
    expect(html).toContain('data-testid="history"');
    expect(html).toContain(HIDDEN);
    expect(html).toContain(`data-testid="download-nightly-${HIDDEN}"`);
    expect(html).toContain(`href="${ORIGIN}/v1/dsh-desktop/linux-x86_64/appimage/nightly/download/${HIDDEN}"`);
    expect(html).toContain('未被 feed 引用');
    expect(html).toContain('历史版本');
    expect(html).toContain('同版本也出现在 Nightly');
  });

  it('renders unreferenced builds and empty state', () => {
    const html = renderToStaticMarkup(<HiddenBuildsSection builds={data.hidden_builds} />);
    expect(html).toContain('data-testid="hidden-builds"');
    expect(html).toContain(HIDDEN);
    expect(html).toContain(`data-testid="download-hidden-nightly-${HIDDEN}"`);
    expect(html).toContain('公开披露种子');
    expect(html).toContain('GitHub Issue/PR');
    const empty = renderToStaticMarkup(<HiddenBuildsSection builds={[]} />);
    expect(empty).toContain('暂未发现');
  });

  it('renders GitHub release correlation with published and missing Linux packages', () => {
    const html = renderToStaticMarkup(<GithubReleasesSection github={data.github} />);
    expect(html).toContain('data-testid="github-releases"');
    expect(html).toContain('dsh-v0.4.0-alpha.1');
    expect(html).toContain('dsh-v0.3.0-rc.5');
    expect(html).toContain('已发布');
    expect(html).toContain('未发布 Linux 包');
    expect(html).toContain('CDN 晚于 Release 6.4 小时');
    expect(html).toContain('feed 引用中');
    expect(html).toContain('pre-release');
    const missing = renderToStaticMarkup(<GithubReleasesSection github={null} />);
    expect(missing).toContain('GitHub 发版数据暂不可用');
  });

  it('renders sources, feed statuses and sync summary without documentation blocks', () => {
    const html = renderToStaticMarkup(<SourcesSection data={data} />);
    expect(html).toContain('data-testid="sources"');
    expect(html).toContain('404 未上线');
    expect(html).toContain('官方尚未上线 stable 更新源');
    expect(html).toContain('定时任务');
    expect(html).toContain('Cloudflare KV');
    expect(html).toContain('20 / 20 次 HEAD');
    expect(html).not.toContain('data-testid="api-docs"');
  });

  it('renders the footer with the non-official disclaimer', () => {
    const html = renderToStaticMarkup(<SiteFooter data={data} />);
    expect(html).toContain('data-testid="footer"');
    expect(html).toContain('非官方');
    expect(html).toContain('Unofficial');
    expect(html).toContain('不镜像、不分发');
    expect(html).toContain('数据来源：download.deepseek.com');
  });

  it('renders loading and error panels', () => {
    const loading = renderToStaticMarkup(<LoadingPanel />);
    expect(loading).toContain('正在加载追踪数据');
    const error = renderToStaticMarkup(<ErrorPanel message="HTTP 500" onRetry={() => undefined} refreshing={false} />);
    expect(error).toContain('无法加载追踪数据');
    expect(error).toContain('HTTP 500');
    expect(error).toContain('重试');
  });
});
