import { useState } from 'react';
import type { BuildView, ChannelView, GithubReleaseView, OverviewResponse } from '../../shared/api';
import type { Channel } from '../../shared/types';
import {
  DISCLAIMER,
  FEED_PATHS,
  SITE_NAME,
  TRACKED_CHANNELS,
  UPSTREAM_REPO_URL,
  UPSTREAM_SITE_URL,
  apiDownloadLatestPath,
  apiLatestPath,
} from '../../shared/constants';
import {
  CHANNEL_META,
  buildStatusTone,
  channelTitle,
  feedStateLabel,
  feedStateTone,
  feedStatusLabel,
  feedStatusTone,
  formatBytes,
  formatCount,
  formatDateTime,
  formatLagHours,
  formatStaging,
  shortenSha,
  sourceLabel,
  statusLabel,
  trackedChannelLabel,
  triggerLabel,
} from '../lib/format';
import {
  Badge,
  BrandMark,
  CopyButton,
  DownloadIcon,
  ExternalIcon,
  ExternalLink,
  InfoIcon,
  TerminalIcon,
} from './ui';

export function SectionHeading({
  eyebrow,
  title,
  description,
}: {
  eyebrow: string;
  title: string;
  description?: string;
}) {
  return (
    <header className="section-heading">
      <p className="section-eyebrow">{eyebrow}</p>
      <h2 className="section-title">{title}</h2>
      {description ? <p className="section-description">{description}</p> : null}
    </header>
  );
}

function HeroStat({ label, value }: { label: string; value: string }) {
  return (
    <div className="stat">
      <span className="stat-value">{value}</span>
      <span className="stat-label">{label}</span>
    </div>
  );
}

export function Hero({ data, origin }: { data: OverviewResponse; origin: string }) {
  const host = origin.replace(/^https?:\/\//, '');
  const nightly = data.channels.nightly.latest;
  const develop = data.channels.develop.latest;
  const stats = data.stats;
  const statItems = [
    { label: '追踪构建', value: formatCount(stats.total_builds) },
    { label: '未引用构建', value: formatCount(stats.hidden_builds) },
    { label: 'GitHub Releases', value: formatCount(stats.releases) },
    { label: '含 Linux 包的 Release', value: formatCount(stats.releases_with_linux_appimage) },
  ];
  const locationHint = nightly
    ? `download.deepseek.com/dsh-desk/bin/linux-x64/${nightly.filename}`
    : 'download.deepseek.com/dsh-desk/bin/linux-x64/…';

  return (
    <section className="hero" data-testid="hero">
      <div className="container hero-grid">
        <div className="hero-copy">
          <p className="eyebrow">
            <span className="eyebrow-dot" aria-hidden="true" /> 非官方社区项目 · Unofficial community project
          </p>
          <h1 className="hero-title">
            DeepSeek Harness <span className="title-gradient">Linux 构建追踪</span>
          </h1>
          <p className="hero-platform">Linux x86_64 · AppImage</p>
          <p className="hero-lead">
            持续追踪官方 CDN 上 <strong>nightly</strong> 与 <strong>develop</strong> 两个更新源的 Linux
            桌面端 AppImage，对照 GitHub 发版记录，发现未被更新源引用的构建，并提供稳定的版本号与下载跳转 API。
          </p>
          <div className="hero-actions">
            <a className="button button-primary" href={apiDownloadLatestPath('nightly')}>
              <DownloadIcon size={18} /> 下载 Nightly
            </a>
            <a className="button button-secondary" href={apiDownloadLatestPath('develop')}>
              <DownloadIcon size={18} /> 下载 Develop
            </a>
            <ExternalLink href={UPSTREAM_SITE_URL} className="button button-ghost">
              官方站点 <ExternalIcon size={14} />
            </ExternalLink>
            <ExternalLink href={UPSTREAM_REPO_URL} className="button button-ghost">
              GitHub 仓库 <ExternalIcon size={14} />
            </ExternalLink>
          </div>
          <p className="hero-disclaimer">
            <InfoIcon size={16} /> 本站为非官方社区项目，与 DeepSeek 官方无关联。下载按钮通过本站 API
            302 跳转到官方 CDN，本站不镜像、不托管任何安装包。
          </p>
        </div>
        <aside className="hero-panel" aria-label="最新构建概览">
          <div className="terminal">
            <div className="terminal-bar" aria-hidden="true">
              <span className="terminal-dot terminal-dot-red" />
              <span className="terminal-dot terminal-dot-yellow" />
              <span className="terminal-dot terminal-dot-green" />
              <span className="terminal-title">dsh-linux-tracker · latest</span>
            </div>
            <div className="terminal-body">
              <p className="terminal-line">
                <span className="terminal-prompt">$</span> curl -s {host}
                {apiLatestPath('nightly')}
              </p>
              <p className="terminal-output">{nightly?.version ?? '暂无可用数据'}</p>
              <p className="terminal-line">
                <span className="terminal-prompt">$</span> curl -s {host}
                {apiLatestPath('develop')}
              </p>
              <p className="terminal-output">{develop?.version ?? '暂无可用数据'}</p>
              <p className="terminal-line">
                <span className="terminal-prompt">$</span> curl -sI {host}
                {apiDownloadLatestPath('nightly')}
              </p>
              <p className="terminal-output terminal-output-muted">
                <span className="terminal-status">302</span> {locationHint}
              </p>
            </div>
          </div>
          <div className="stat-row">
            {statItems.map((item) => (
              <HeroStat key={item.label} label={item.label} value={item.value} />
            ))}
          </div>
          <p className="hero-updated">最近更新：{formatDateTime(data.state_updated_at ?? data.generated_at)}</p>
        </aside>
      </div>
    </section>
  );
}

function ChannelCard({ view }: { view: ChannelView }) {
  const { channel, latest, feed } = view;
  const meta = CHANNEL_META[channel];
  const hint = latest
    ? latest.feed_state === 'current'
      ? `版本 ${latest.version} 正被官方更新源引用。`
      : `当前 feed 未引用 ${latest.version}，该版本由探测发现并保留为历史下载。`
    : '';
  return (
    <article className={`channel-card channel-card-${channel}`} data-testid={`channel-${channel}`}>
      <div className="channel-head">
        <div className={`channel-icon channel-icon-${channel}`}>
          <TerminalIcon size={22} />
        </div>
        <div className="channel-heading">
          <div className="channel-title-row">
            <h3 className="channel-title">{meta.title}</h3>
            <Badge tone={meta.tone}>{meta.label}</Badge>
            <Badge tone={feedStatusTone(feed.status)}>{feedStatusLabel(feed.status)}</Badge>
          </div>
          <p className="channel-description">{meta.description}</p>
        </div>
      </div>
      <div className="channel-version-box">
        <div>
          <p className="field-label">最新版本</p>
          <p className="channel-version">{latest ? latest.version : '暂无可用构建'}</p>
        </div>
        {latest?.github?.tag && latest.github.release_url ? (
          <ExternalLink href={latest.github.release_url} className="release-chip">
            <ExternalIcon size={13} /> {latest.github.tag}
          </ExternalLink>
        ) : null}
      </div>
      {latest ? (
        <>
          <dl className="channel-facts">
            <div>
              <dt>发布时间</dt>
              <dd>{formatDateTime(latest.release_date ?? latest.verification.last_modified)}</dd>
            </div>
            <div>
              <dt>CDN Last-Modified</dt>
              <dd>{formatDateTime(latest.verification.last_modified)}</dd>
            </div>
            <div>
              <dt>下载大小</dt>
              <dd>{formatBytes(latest.size)}</dd>
            </div>
            <div>
              <dt>灰度比例</dt>
              <dd>{formatStaging(latest.staging_percentage)}</dd>
            </div>
          </dl>
          <div className="sha-box">
            <div className="sha-head">
              <span className="field-label">SHA-512 (Base64)</span>
              {latest.sha512 ? <CopyButton text={latest.sha512} label={`${meta.title} SHA-512`} /> : null}
            </div>
            <code
              className="sha-value"
              data-testid={`sha512-${channel}`}
              title={latest.sha512 ?? undefined}
            >
              {shortenSha(latest.sha512)}
            </code>
          </div>
          <div className="channel-actions">
            <a
              className="button button-primary channel-download"
              data-testid={`download-latest-${channel}`}
              href={apiDownloadLatestPath(channel)}
            >
              <DownloadIcon size={18} /> 下载 {meta.title}
            </a>
            <ExternalLink href={latest.url} className="button button-ghost button-small">
              官方 CDN 直链 <ExternalIcon size={14} />
            </ExternalLink>
          </div>
          <p className="channel-hint">
            Linux x86_64 · AppImage。点击下载将经本站 API 以 302 跳转到官方 CDN，本站不镜像文件。
          </p>
          {hint ? <p className="channel-note">{hint}</p> : null}
        </>
      ) : (
        <div className="channel-unavailable">
          <p>当前没有可用构建。</p>
          <p className="channel-hint">
            官方更新源状态：{feedStatusLabel(feed.status)}
            {feed.error ? `（${feed.error}）` : ''}。
          </p>
        </div>
      )}
      <div className="feed-line">
        <span className={`status-dot status-dot-${feed.status}`} aria-hidden="true" />
        <span className="feed-line-text">
          官方更新源 <code className="inline-code">{FEED_PATHS[feed.channel]}</code> {feedStatusLabel(feed.status)}
          {feed.version ? ` · 指向 ${feed.version}` : ''}
        </span>
        <ExternalLink href={feed.url} className="text-link feed-link">
          feed <ExternalIcon size={12} />
        </ExternalLink>
      </div>
    </article>
  );
}

export function ChannelsSection({ channels }: { channels: Record<Channel, ChannelView> }) {
  return (
    <section id="channels" className="section">
      <div className="container">
        <SectionHeading
          eyebrow="DOWNLOAD"
          title="下载 Linux AppImage"
          description="来自官方更新源的两个渠道。下载请求由本站 API 302 跳转到官方 CDN 原始文件，不经过本站转发。"
        />
        <div className="channel-grid">
          <ChannelCard view={channels.nightly} />
          <ChannelCard view={channels.develop} />
        </div>
      </div>
    </section>
  );
}

export function HiddenBuildsSection({ builds }: { builds: BuildView[] }) {
  const available = builds.filter((build) => build.verification.status === 'available');
  return (
    <section id="hidden" className="section section-soft" data-testid="hidden-builds">
      <div className="container">
        <SectionHeading
          eyebrow="UNREFERENCED BUILDS"
          title="未被 feed 引用的构建"
          description="通过公开披露线索、GitHub 搜索与命名规则探测发现的 CDN 残留构建；它们不在当前更新源中，站点会继续校验其可用性。"
        />
        {available.length === 0 ? (
          <p className="empty-note">暂未发现未被更新源引用的可用构建，后台会持续探测。</p>
        ) : (
          <div className="hidden-grid">
            {available.map((build) => (
              <article className="hidden-card" key={`${build.channel}-${build.version}`}>
                <div className="hidden-top">
                  <code className="version-id">{build.version}</code>
                  <Badge tone="warning">{channelTitle(build.channel)}</Badge>
                </div>
                <div className="badges">
                  {build.sources.map((source) => (
                    <Badge key={source} tone="neutral">
                      {sourceLabel(source)}
                    </Badge>
                  ))}
                </div>
                <p className="hidden-meta">
                  {formatBytes(build.size)} · {formatDateTime(build.verification.last_modified)}
                </p>
                <a
                  className="button button-outline button-small"
                  data-testid={`download-hidden-${build.channel}-${build.version}`}
                  href={build.download_url}
                >
                  <DownloadIcon size={14} /> 下载此版本
                </a>
              </article>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}

function HistoryRow({ build }: { build: BuildView }) {
  const github = build.github;
  const available = build.verification.status !== 'missing';
  return (
    <li className="version-row">
      <div className="version-main">
        <code className="version-id">{build.version}</code>
        <div className="badges">
          <Badge tone={buildStatusTone(build.verification.status)}>
            {statusLabel(build.verification.status, build.verification.http_status)}
          </Badge>
          <Badge tone={feedStateTone(build.feed_state)}>{feedStateLabel(build.feed_state)}</Badge>
          {build.sources.map((source) => (
            <Badge key={source} tone="neutral">
              {sourceLabel(source)}
            </Badge>
          ))}
          {github?.tag && github.release_url ? (
            <ExternalLink href={github.release_url} className="badge badge-gh">
              <ExternalIcon size={11} /> {github.tag}
              {github.exact ? '' : ' · 扩展'}
            </ExternalLink>
          ) : null}
        </div>
      </div>
      <div className="version-facts">
        <span>{formatBytes(build.size)}</span>
        <span>{formatDateTime(build.verification.last_modified ?? build.release_date)}</span>
        {build.mirrors.length > 0 ? (
          <span>同版本也出现在 {build.mirrors.map((mirror) => channelTitle(mirror.channel)).join(' / ')}</span>
        ) : null}
      </div>
      {available ? (
        <a
          className="button button-outline button-small"
          data-testid={`download-${build.channel}-${build.version}`}
          href={build.download_url}
        >
          <DownloadIcon size={14} /> 下载此版本
        </a>
      ) : (
        <span className="button button-outline button-small is-disabled" aria-disabled="true">
          不可用
        </span>
      )}
    </li>
  );
}

export function HistorySection({ channels }: { channels: Record<Channel, ChannelView> }) {
  const channelOrder: Channel[] = ['nightly', 'develop'];
  return (
    <section id="history" className="section" data-testid="history">
      <div className="container">
        <SectionHeading
          eyebrow="BUILD HISTORY"
          title="历史版本"
          description="保留每个渠道曾经出现过的构建：feed 当前指向、历史 feed 与探测发现的版本，均可通过旧版本下载接口跳转（若 CDN 仍保留该文件）。"
        />
        <div className="history-grid">
          {channelOrder.map((channel) => {
            const view = channels[channel];
            const versions = view.versions;
            const meta = CHANNEL_META[channel];
            return (
              <div className="panel history-panel" key={channel}>
                <div className="panel-head">
                  <h3 className="panel-title">
                    {meta.title} <span className="panel-title-sub">{meta.label}</span>
                  </h3>
                  <Badge tone={meta.tone}>{versions.length} 个版本</Badge>
                </div>
                {versions.length === 0 ? (
                  <p className="empty-note">该渠道暂无已追踪版本。</p>
                ) : (
                  <ul className="version-list">
                    {versions.map((build) => (
                      <HistoryRow key={build.version} build={build} />
                    ))}
                  </ul>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}

function ReleaseRow({ release }: { release: GithubReleaseView }) {
  return (
    <tr>
      <td>
        <div className="release-cell">
          <ExternalLink href={release.html_url} className="release-link">
            {release.tag}
          </ExternalLink>
          <div className="badges">
            {release.prerelease ? <Badge tone="warning">pre-release</Badge> : <Badge tone="neutral">release</Badge>}
            {release.feed_referenced ? <Badge tone="accent">feed 引用中</Badge> : null}
            <Badge tone="neutral">{release.assets_count} assets</Badge>
          </div>
        </div>
      </td>
      <td className="cell-date">{formatDateTime(release.published_at)}</td>
      <td>
        <Badge tone={release.linux_appimage ? 'success' : 'neutral'}>
          {release.linux_appimage ? '已发布' : '未发布'}
        </Badge>
      </td>
      <td>
        {release.cdn_builds.length === 0 ? (
          <span className="muted">—</span>
        ) : (
          <div className="cdn-builds">
            {release.cdn_builds.map((build) => (
              <a
                className="cdn-build-link"
                key={`${build.channel}-${build.version}`}
                href={build.download_url}
              >
                <span className="channel-mark">{channelTitle(build.channel)}</span> {build.version}
              </a>
            ))}
          </div>
        )}
        {release.dated_builds.length > 0 ? (
          <p className="dated-list">带日期扩展：{release.dated_builds.join('、')}</p>
        ) : null}
      </td>
      <td>{release.linux_appimage ? formatLagHours(release.lag_hours) : '未发布 Linux 包'}</td>
      <td>
        <ExternalLink href={release.html_url} className="text-link">
          GitHub <ExternalIcon size={12} />
        </ExternalLink>
      </td>
    </tr>
  );
}

const RECENT_RELEASE_LIMIT = 8;

export function GithubReleasesSection({ github }: { github: OverviewResponse['github'] }) {
  const [showAll, setShowAll] = useState(false);
  const releases = github?.releases ?? [];
  const visible = showAll ? releases : releases.slice(0, RECENT_RELEASE_LIMIT);
  return (
    <section id="releases" className="section" data-testid="github-releases">
      <div className="container">
        <SectionHeading
          eyebrow="GITHUB RELEASES"
          title="GitHub 发版对照"
          description="把 dsh-v* 标签的发布记录与 CDN 构建一一对照，展示哪些版本有 Linux AppImage、CDN 相对 Release 的滞后，以及带日期编号的扩展构建。"
        />
        {!github ? (
          <p className="empty-note">GitHub 发版数据暂不可用，后台会继续重试。</p>
        ) : releases.length === 0 ? (
          <p className="empty-note">暂未读取到 GitHub Release。</p>
        ) : (
          <div className="table-scroll">
            <table className="release-table">
              <thead>
                <tr>
                  <th>Release / Tag</th>
                  <th>发布时间</th>
                  <th>Linux AppImage</th>
                  <th>CDN 构建</th>
                  <th>CDN 相对 Release</th>
                  <th>链接</th>
                </tr>
              </thead>
              <tbody>
                {visible.map((release) => (
                  <ReleaseRow key={release.tag} release={release} />
                ))}
              </tbody>
            </table>
          </div>
        )}
        {releases.length > RECENT_RELEASE_LIMIT ? (
          <div className="release-more">
            <button
              type="button"
              className="button button-outline button-small"
              onClick={() => setShowAll((value) => !value)}
            >
              {showAll ? '收起旧 Release' : `展开全部 ${releases.length} 个 Release`}
            </button>
            {!showAll ? (
              <span className="release-more-hint">
                默认显示最近 {RECENT_RELEASE_LIMIT} 个；更早的 Release 多早于 Linux 打包启用时间（2026-12-15）。
              </span>
            ) : null}
          </div>
        ) : null}
        <p className="section-note">
          官方 Release 当前不带安装包 assets，Linux AppImage 只发布在 CDN；“带日期扩展”表示与 Release
          版本同前缀的探测构建。
        </p>
      </div>
    </section>
  );
}

function FeedCard({ channel, feed }: { channel: string; feed: OverviewResponse['feeds']['nightly'] }) {
  return (
    <article className="feed-card">
      <div className="feed-card-head">
        <h3>{trackedChannelLabel(channel)}</h3>
        <Badge tone={feedStatusTone(feed.status)}>{feedStatusLabel(feed.status)}</Badge>
      </div>
      <p className="feed-url">
        <ExternalLink href={feed.url} className="text-link">
          {feed.url.replace(/^https?:\/\//, '')}
        </ExternalLink>
      </p>
      <dl className="feed-facts">
        <div>
          <dt>当前版本</dt>
          <dd>{feed.version ?? '—'}</dd>
        </div>
        <div>
          <dt>抓取时间</dt>
          <dd>{formatDateTime(feed.fetched_at)}</dd>
        </div>
        {feed.staging_percentage !== null ? (
          <div>
            <dt>灰度</dt>
            <dd>{formatStaging(feed.staging_percentage)}</dd>
          </div>
        ) : null}
        {feed.last_modified ? (
          <div>
            <dt>Last-Modified</dt>
            <dd>{formatDateTime(feed.last_modified)}</dd>
          </div>
        ) : null}
      </dl>
      {feed.error ? <p className="feed-error">{feed.error}</p> : null}
      {channel === 'stable' ? <p className="feed-note">官方尚未上线 stable 更新源（404）。</p> : null}
    </article>
  );
}

export function SourcesSection({ data }: { data: OverviewResponse }) {
  const sync = data.sync;
  const repoUrl = `https://github.com/${data.github?.repo ?? 'deepseek-ai/deepseek-harness'}`;
  return (
    <section id="sources" className="section section-soft" data-testid="sources">
      <div className="container">
        <SectionHeading
          eyebrow="SOURCES & SYNC"
          title="渠道与数据源"
          description="数据来自官方 CDN 更新源与 GitHub 公开 API；Linux ARM64 产物目前也未上线。"
        />
        <div className="feeds-grid">
          {TRACKED_CHANNELS.map((channel) => (
            <FeedCard key={channel} channel={channel} feed={data.feeds[channel]} />
          ))}
        </div>
        <div className="panel sync-panel">
          <div className="panel-head">
            <h3 className="panel-title">最近一次同步</h3>
            <Badge tone={sync ? (sync.github.ok ? 'success' : 'warning') : 'neutral'}>
              {sync ? triggerLabel(sync.trigger) : '尚未同步'}
            </Badge>
          </div>
          {sync ? (
            <dl className="kv-list">
              <div>
                <dt>完成时间</dt>
                <dd>{formatDateTime(sync.finished_at)}</dd>
              </div>
              <div>
                <dt>Feed 状态</dt>
                <dd>
                  {sync.feeds
                    .map(
                      (feed) =>
                        `${trackedChannelLabel(feed.channel)} ${feedStatusLabel(feed.status)}${feed.version ? ` (${feed.version})` : ''}`,
                    )
                    .join(' · ')}
                </dd>
              </div>
              <div>
                <dt>GitHub</dt>
                <dd>
                  {sync.github.ok
                    ? `${formatCount(sync.github.releases)} 个 Release`
                    : `失败：${sync.github.error ?? 'unknown'}`}
                </dd>
              </div>
              <div>
                <dt>探测预算</dt>
                <dd>
                  {formatCount(sync.probes.attempted)} / {formatCount(sync.probes.budget)} 次 HEAD，发现{' '}
                  {formatCount(sync.probes.found)} 个构建
                </dd>
              </div>
              <div>
                <dt>新增版本</dt>
                <dd>{sync.new_versions.length > 0 ? sync.new_versions.join('、') : '无'}</dd>
              </div>
              <div>
                <dt>失效版本</dt>
                <dd>{sync.missing_versions.length > 0 ? sync.missing_versions.join('、') : '无'}</dd>
              </div>
            </dl>
          ) : (
            <p className="empty-note">尚未产生同步记录。</p>
          )}
          {sync && sync.errors.length > 0 ? (
            <p className="feed-error">同步告警：{sync.errors.join('；')}</p>
          ) : null}
          <div className="source-footer">
            <span>状态更新时间：{formatDateTime(data.state_updated_at)}</span>
            <span>状态存储：{data.stats.stored_source === 'kv' ? 'Cloudflare KV' : 'Worker 内存'}</span>
            <ExternalLink href={repoUrl} className="text-link">
              GitHub 仓库 <ExternalIcon size={12} />
            </ExternalLink>
          </div>
        </div>
      </div>
    </section>
  );
}

const CURRENT_YEAR = new Date().getFullYear();

export function SiteFooter({ data }: { data: OverviewResponse | null }) {
  const disclaimer = data?.site.disclaimer ?? DISCLAIMER;
  return (
    <footer className="site-footer" data-testid="footer">
      <div className="container">
        <div className="footer-top">
          <div className="footer-brand">
            <BrandMark size={34} />
            <div className="footer-brand-text">
              <strong>{SITE_NAME}</strong>
              <span>非官方 · Unofficial</span>
            </div>
          </div>
          <p className="footer-disclaimer">
            {disclaimer}{' '}
            <span className="footer-en">
              Unofficial community project; not affiliated with DeepSeek. Downloads link directly to the official
              CDN; no binaries are hosted here.
            </span>
          </p>
        </div>
        <div className="footer-links">
          <ExternalLink href={UPSTREAM_SITE_URL}>官方站点</ExternalLink>
          <ExternalLink href={UPSTREAM_REPO_URL}>GitHub 仓库</ExternalLink>
          <ExternalLink href={apiLatestPath('nightly')}>Nightly API</ExternalLink>
          <a href="#top">返回顶部</a>
        </div>
        <div className="footer-bottom">
          <span>
            © {CURRENT_YEAR} {SITE_NAME} · 非官方社区项目
          </span>
          <span>数据来源：download.deepseek.com（官方 CDN）· GitHub Public API</span>
        </div>
      </div>
    </footer>
  );
}

export function LoadingPanel() {
  return (
    <div className="container loading-view" aria-busy="true" aria-label="正在加载追踪数据">
      <div className="skeleton skeleton-title" />
      <div className="skeleton skeleton-line" />
      <div className="skeleton skeleton-line skeleton-line-short" />
      <div className="skeleton-grid">
        <div className="skeleton skeleton-card" />
        <div className="skeleton skeleton-card" />
      </div>
    </div>
  );
}

export function ErrorPanel({
  message,
  onRetry,
  refreshing,
}: {
  message: string;
  onRetry: () => void;
  refreshing: boolean;
}) {
  return (
    <div className="container">
      <div className="state-panel" role="alert">
        <h2>无法加载追踪数据</h2>
        <p>{message}</p>
        <p className="state-hint">
          请确认 Worker 可访问 `/v1/dsh-desktop/linux-x86_64/appimage/overview`。
        </p>
        <button type="button" className="button button-primary" onClick={onRetry} disabled={refreshing}>
          {refreshing ? '重试中…' : '重试'}
        </button>
      </div>
    </div>
  );
}
