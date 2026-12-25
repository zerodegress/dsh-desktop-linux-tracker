import { useCallback, useEffect, useRef, useState } from 'react';
import type { OverviewResponse } from '../shared/api';
import { API_PREFIX, SITE_NAME, UPSTREAM_REPO_URL, UPSTREAM_SITE_URL } from '../shared/constants';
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
} from './components/sections';
import {
  BrandMark,
  ExternalIcon,
  ExternalLink,
  GithubIcon,
  MoonIcon,
  RefreshIcon,
  SunIcon,
} from './components/ui';
import { THEME_KEY, readInitialTheme, storageSet } from './lib/theme';
import type { Theme } from './lib/theme';

type LoadMode = 'initial' | 'manual' | 'background';

const NAV_ITEMS = [
  { href: '#channels', label: '下载' },
  { href: '#hidden', label: '未引用构建' },
  { href: '#history', label: '历史版本' },
  { href: '#releases', label: 'GitHub 对照' },
  { href: '#sources', label: '数据源' },
];

const POLL_INTERVAL_MS = 60_000;

export default function App() {
  const [data, setData] = useState<OverviewResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(true);
  const [theme, setTheme] = useState<Theme>(readInitialTheme);
  const activeRef = useRef(true);

  const loadOverview = useCallback(async (mode: LoadMode) => {
    if (mode !== 'background') setRefreshing(true);
    try {
      const response = await fetch(`${API_PREFIX}/overview`, { headers: { accept: 'application/json' } });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const payload = (await response.json()) as OverviewResponse;
      if (!activeRef.current) return;
      setData(payload);
      setError(null);
    } catch (cause) {
      if (!activeRef.current) return;
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      if (activeRef.current && mode !== 'background') setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    activeRef.current = true;
    void loadOverview('initial');
    const timer = window.setInterval(() => {
      if (!document.hidden) void loadOverview('background');
    }, POLL_INTERVAL_MS);
    const onVisibility = () => {
      if (!document.hidden) void loadOverview('background');
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      activeRef.current = false;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [loadOverview]);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    storageSet(THEME_KEY, theme);
  }, [theme]);

  const origin = typeof window === 'undefined' ? '' : window.location.origin;
  const themeLabel = theme === 'dark' ? '切换到浅色主题' : '切换到深色主题';

  return (
    <div className="app" id="top">
      <a className="skip-link" href="#main">
        跳到主要内容
      </a>
      <div className="unofficial-ribbon" data-testid="unofficial-banner" role="note">
        <div className="container ribbon-inner">
          <span className="ribbon-badge">非官方 · Unofficial</span>
          <span className="ribbon-text">
            非官方社区项目，与 DeepSeek 官方无关；所有下载均 302 跳转到官方 CDN。
          </span>
          <ExternalLink href={UPSTREAM_SITE_URL} className="ribbon-link">
            官方站点 <ExternalIcon size={13} />
          </ExternalLink>
        </div>
      </div>
      <header className="site-header">
        <div className="container header-inner">
          <a className="brand" href="#top" aria-label={`${SITE_NAME} 顶部`}>
            <BrandMark size={36} />
            <span className="brand-text">
              <strong>{SITE_NAME}</strong>
              <small>非官方 · Unofficial</small>
            </span>
          </a>
          <nav className="nav-links" aria-label="页面导航">
            {NAV_ITEMS.map((item) => (
              <a key={item.href} href={item.href}>
                {item.label}
              </a>
            ))}
          </nav>
          <div className="header-actions">
            <button
              type="button"
              className="icon-button"
              onClick={() => void loadOverview('manual')}
              disabled={refreshing}
              aria-label="刷新数据"
              title={refreshing ? '刷新中…' : '刷新数据'}
            >
              <RefreshIcon size={18} />
            </button>
            <button
              type="button"
              className="icon-button"
              onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
              aria-label={themeLabel}
              title={themeLabel}
            >
              {theme === 'dark' ? <SunIcon size={18} /> : <MoonIcon size={18} />}
            </button>
            <ExternalLink href={UPSTREAM_REPO_URL} className="icon-button">
              <GithubIcon size={18} />
              <span className="sr-only">GitHub 仓库</span>
            </ExternalLink>
          </div>
        </div>
      </header>
      <main id="main">
        {data ? (
          <>
            {error ? (
              <div className="container">
                <p className="refresh-warning" role="status">
                  刷新失败（{error}），当前展示上一次成功获取的数据。
                </p>
              </div>
            ) : null}
            <Hero data={data} origin={origin} />
            <ChannelsSection channels={data.channels} />
            <HiddenBuildsSection builds={data.hidden_builds} />
            <HistorySection channels={data.channels} />
            <GithubReleasesSection github={data.github} />
            <SourcesSection data={data} />
          </>
        ) : error ? (
          <ErrorPanel message={error} onRetry={() => void loadOverview('manual')} refreshing={refreshing} />
        ) : (
          <LoadingPanel />
        )}
      </main>
      <SiteFooter data={data} />
    </div>
  );
}
