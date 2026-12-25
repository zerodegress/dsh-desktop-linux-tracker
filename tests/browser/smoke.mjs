#!/usr/bin/env node
import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import {
  API_PREFIX, SITE_NAME, UPSTREAM_REPO_URL, UPSTREAM_SITE_URL,
} from '../../src/shared/constants.ts';
import {
  ALPHA, ALPHA_SHA512, DEVELOP_VERSIONS, HIDDEN_BUILD_VERSIONS, HIDDEN_SEED, NIGHTLY_VERSIONS,
  OVERVIEW_PATH, PROBE_BUILD, RELEASES,
} from '../e2e/lib/fixture-expectations.mjs';
import { REPO_ROOT } from '../e2e/lib/wrangler-dev.mjs';
import { createReporter, deepEq, eq, includes, matches, ok, short } from '../e2e/lib/report.mjs';

const CHROMIUM = process.env.CHROMIUM_PATH || '/usr/bin/chromium';
const norm = (value) => String(value ?? '').replace(/[\u00a0\s]+/g, ' ').trim();
const releaseUrl = (tag) => `https://github.com/deepseek-ai/deepseek-harness/releases/tag/${tag}`;
const isIgnoredUrl = (url) => url.startsWith('data:') || url.startsWith('blob:') || /\/favicon\.(svg|ico)(\?|$)/.test(url);

function pngInfo(path) {
  const buf = readFileSync(path);
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const isPng = buf.subarray(0, 8).equals(signature);
  return {
    size: statSync(path).size,
    isPng,
    width: isPng ? buf.readUInt32BE(16) : 0,
    height: isPng ? buf.readUInt32BE(20) : 0,
  };
}

function attachMonitor(page, baseUrl) {
  const origin = new URL(baseUrl).origin;
  const monitor = {
    consoleErrors: [], pageErrors: [], failedRequests: [], badResponses: [], crossOrigin: [], requests: [], overviewRequests: 0,
  };
  page.on('console', (msg) => {
    if (msg.type() !== 'error') return;
    const url = msg.location?.()?.url ?? '';
    if (/favicon/i.test(url) || /favicon/i.test(msg.text())) return;
    monitor.consoleErrors.push({ text: msg.text(), url });
  });
  page.on('pageerror', (err) => monitor.pageErrors.push(err?.message ?? String(err)));
  page.on('request', (req) => {
    const url = req.url();
    monitor.requests.push(url);
    if (url.startsWith('data:') || url.startsWith('blob:')) return;
    try {
      const parsed = new URL(url);
      if (parsed.origin !== origin) monitor.crossOrigin.push(url);
      if (parsed.pathname === `${API_PREFIX}/overview`) monitor.overviewRequests += 1;
    } catch {
      monitor.crossOrigin.push(url);
    }
  });
  page.on('response', (res) => {
    const url = res.url();
    if (isIgnoredUrl(url)) return;
    let sameOrigin = false;
    try { sameOrigin = new URL(url).origin === origin; } catch { }
    if (sameOrigin && res.status() >= 400) monitor.badResponses.push({ status: res.status(), url });
  });
  page.on('requestfailed', (req) => {
    const url = req.url();
    if (isIgnoredUrl(url)) return;
    let sameOrigin = false;
    try { sameOrigin = new URL(url).origin === origin; } catch { }
    if (sameOrigin) monitor.failedRequests.push({ url, error: req.failure()?.errorText ?? '' });
  });
  return monitor;
}

async function waitForRendered(page) {
  await page.waitForSelector('[data-testid="hero"]', { timeout: 15000 });
  await page.waitForFunction((version) => {
    const nightly = document.querySelector('[data-testid="channel-nightly"]');
    const develop = document.querySelector('[data-testid="channel-develop"]');
    const history = document.querySelector('[data-testid="history"]');
    return !!nightly && !!develop && !!history
      && (nightly.innerText || nightly.textContent || '').includes(version)
      && (develop.innerText || develop.textContent || '').includes(version)
      && (history.innerText || history.textContent || '').includes('0.3.0-rc.4.20261218.27');
  }, ALPHA, { timeout: 15000 });
}

export async function runBrowserSmoke({
  baseUrl,
  root = REPO_ROOT,
  screenshotsDir = join(root, '.scratch', 'screenshots'),
  reporter = createReporter(),
} = {}) {
  ok(baseUrl, 'runBrowserSmoke requires a baseUrl');
  const origin = new URL(baseUrl).origin;

  let overview = null;
  await reporter.check('[browser] GET overview succeeds (expectation data)', async () => {
    const res = await fetch(`${baseUrl}${OVERVIEW_PATH}`);
    eq(res.status, 200, 'overview status');
    overview = await res.json();
    ok(Array.isArray(overview.builds), 'overview.builds must be an array');
  });
  if (!overview) {
    reporter.note('overview unavailable; browser checks cannot run');
    return { skipped: true };
  }

  const buildByKey = new Map(overview.builds.map((b) => [`${b.channel}|${b.version}`, b]));
  const feedUrls = {
    nightly: overview.feeds.nightly.url,
    develop: overview.feeds.develop.url,
    stable: overview.feeds.stable.url,
  };

  if (!existsSync(CHROMIUM)) throw new Error(`Chromium not found at ${CHROMIUM}`);
  mkdirSync(screenshotsDir, { recursive: true });
  const chromeConfig = join(root, '.scratch', 'chrome-config');
  const chromeCache = join(root, '.scratch', 'chrome-cache');
  mkdirSync(chromeConfig, { recursive: true });
  mkdirSync(chromeCache, { recursive: true });

  const browser = await chromium.launch({
    executablePath: CHROMIUM,
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu'],
    env: { ...process.env, TMPDIR: '/tmp', XDG_CONFIG_HOME: chromeConfig, XDG_CACHE_HOME: chromeCache },
  });

  try {
    const desktopContext = await browser.newContext({
      viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, colorScheme: 'light', locale: 'zh-CN',
    });
    const page = await desktopContext.newPage();
    const desktopMonitor = attachMonitor(page, baseUrl);
    await page.goto(`${baseUrl}/`, { waitUntil: 'domcontentloaded', timeout: 20000 });
    const rendered = await reporter.check('[browser] overview rendered: channel cards + history populated', async () => {
      await waitForRendered(page);
    });
    if (!rendered) reporter.note('initial render check failed; later browser checks may cascade');

    const sectionText = async (testid) => {
      const locator = page.locator(`[data-testid="${testid}"]`).first();
      await locator.waitFor({ state: 'attached', timeout: 5000 });
      return norm(await locator.innerText({ timeout: 5000 }));
    };
    const cardText = async (channel) => norm(await page.locator(`[data-testid="channel-${channel}"]`).first().innerText({ timeout: 6000 }));

    await reporter.check('[browser] unofficial banner: 非官方 + Unofficial + not affiliated, above the fold', async () => {
      const banner = page.locator('[data-testid="unofficial-banner"]').first();
      const text = norm(await banner.innerText({ timeout: 5000 }));
      includes(text, '非官方', 'banner text');
      matches(text, /Unofficial/i, 'banner text');
      matches(text, /not affiliated|无任何关联|无关联|无关|no affiliation/i, 'banner disclaimer');
      const box = await banner.boundingBox();
      ok(box && box.y < 900, `banner must be above the fold on 1440x900 (box=${short(box)})`);
    });

    await reporter.check('[browser] hero: DeepSeek Harness + Linux 构建追踪 + platform note + non-official notice', async () => {
      const text = await sectionText('hero');
      includes(text, 'DeepSeek Harness', 'hero product name');
      includes(text, 'Linux 构建追踪', 'hero Chinese headline');
      matches(text, /Linux\s+x86_64\s*·\s*AppImage/, 'hero platform note');
      matches(text, /非官方|Unofficial/i, 'hero non-official notice');
    });

    await reporter.check('[browser] hero links: official site + GitHub, target=_blank, rel noopener noreferrer', async () => {
      for (const url of [UPSTREAM_SITE_URL, UPSTREAM_REPO_URL]) {
        const count = await page.locator(`[data-testid="hero"] a[href="${url}"]`).count();
        ok(count > 0, `hero link to ${url} missing`);
        const link = page.locator(`[data-testid="hero"] a[href="${url}"]`).first();
        eq(await link.getAttribute('target', { timeout: 3000 }), '_blank', `hero link ${url} target`);
        const rel = ((await link.getAttribute('rel', { timeout: 3000 })) ?? '').split(/\s+/);
        for (const token of ['noopener', 'noreferrer']) {
          ok(rel.includes(token), `hero link ${url} rel must include ${token}; got ${rel.join(' ')}`);
        }
      }
    });

    await reporter.check('[browser] channel cards: Nightly 每日构建 / Develop 开发版 + latest 0.4.0-alpha.1', async () => {
      const nightly = await cardText('nightly');
      const develop = await cardText('develop');
      includes(nightly, 'Nightly', 'nightly title');
      includes(nightly, '每日构建', 'nightly Chinese label');
      includes(develop, 'Develop', 'develop title');
      includes(develop, '开发版', 'develop Chinese label');
      includes(nightly, ALPHA, 'nightly latest version');
      includes(develop, ALPHA, 'develop latest version');
    });

    await reporter.check('[browser] channel cards: size (MiB + bytes), dates, staging %, platform + CDN redirect notes', async () => {
      for (const channel of ['nightly', 'develop']) {
        const text = await cardText(channel);
        matches(text, /MiB/, `${channel} size unit`);
        matches(text, /411[\s,.]?320[\s,.]?769/, `${channel} size in bytes`);
        matches(text, /2026[-/.]12[-/.]2[34]/, `${channel} release/last-modified date`);
        matches(text, /(100\s*%|staging[^0-9]{0,12}100|发布比例[^0-9]{0,12}100)/i, `${channel} staging percentage`);
        matches(text, /Linux\s*x86_64\s*·?\s*AppImage/, `${channel} platform note`);
        matches(text, /(官方\s*CDN|official\s*CDN)/i, `${channel} official CDN note`);
        matches(text, /(跳转|重定向|redirect)/i, `${channel} redirect note`);
      }
    });

    await reporter.check('[browser] sha512-nightly/develop exist, full hash reachable, truncated display', async () => {
      for (const channel of ['nightly', 'develop']) {
        const selector = `[data-testid="sha512-${channel}"]`;
        const info = await page.evaluate(({ sel, full }) => {
          const el = document.querySelector(sel);
          if (!el) return null;
          const title = el.getAttribute('title') || '';
          const text = el.innerText || el.textContent || '';
          let attrsWithHash = false;
          const nodes = [el, ...Array.from(el.querySelectorAll('*'))];
          for (const node of nodes) {
            for (const name of ['title', 'aria-label', 'data-value', 'data-full', 'data-clipboard-text']) {
              const value = node.getAttribute?.(name);
              if (value && value.includes(full)) attrsWithHash = true;
            }
          }
          const buttonsInEl = el.matches('button') ? 1 : el.querySelectorAll('button, [role="button"]').length;
          const parent = el.parentElement;
          const buttonsNearby = parent ? parent.querySelectorAll('button, [role="button"]').length : 0;
          return { title, text: text.trim(), attrsWithHash, buttonsInEl, buttonsNearby };
        }, { sel: selector, full: ALPHA_SHA512 });
        ok(info, `${selector} missing`);
        const fullAvailable = info.title.includes(ALPHA_SHA512) || info.text.includes(ALPHA_SHA512) || info.attrsWithHash;
        ok(fullAvailable || info.buttonsInEl + info.buttonsNearby > 0, `${channel}: full sha512 not reachable via title/attributes nor a copy button (text=${short(info.text)})`);
        if (info.title.includes(ALPHA_SHA512)) {
          ok(info.text.length < ALPHA_SHA512.length, `${channel}: visible sha512 text should be truncated (len=${info.text.length})`);
        }
      }
    });

    await reporter.check('[browser] download-latest-*: real <a>, exact href, 下载 label, notes, feed link/badge', async () => {
      for (const channel of ['nightly', 'develop']) {
        const label = channel === 'nightly' ? 'Nightly' : 'Develop';
        const selector = `[data-testid="download-latest-${channel}"]`;
        const info = await page.evaluate((sel) => {
          const el = document.querySelector(sel);
          if (!el) return null;
          return { tag: el.tagName, href: el.getAttribute('href'), resolved: el.href, text: (el.innerText || '').replace(/\s+/g, ' ').trim() };
        }, selector);
        ok(info, `${selector} missing`);
        eq(info.tag, 'A', `${selector} must be a real anchor`);
        eq(info.href, `${API_PREFIX}/${channel}/download/latest`, `${selector} href attribute`);
        eq(info.resolved, `${origin}${API_PREFIX}/${channel}/download/latest`, `${selector} resolved href`);
        includes(info.text, `下载 ${label}`, `${selector} label`);
        const text = await cardText(channel);
        const feedAnchor = await page.evaluate(({ channel: ch, feedUrl }) => {
          const section = document.querySelector(`[data-testid="channel-${ch}"]`);
          if (!section) return { found: false, anchors: [] };
          const anchors = Array.from(section.querySelectorAll('a[href]')).map((a) => a.href);
          return { found: anchors.includes(feedUrl), anchors };
        }, { channel, feedUrl: feedUrls[channel] });
        ok(feedAnchor.found, `${channel} card must link to its feed URL ${feedUrls[channel]} (anchors=${short(feedAnchor.anchors)})`);
        matches(text, /(^|[\s:：])ok([\s:：,，]|$)|正常|在线/i, `${channel} feed status badge`);
      }
    });

    await reporter.check('[browser] history: every build has download-{channel}-{version} href = build.download_url, nightly then develop, semver desc', async () => {
      const text = await sectionText('history');
      matches(text, /历史版本|Build history/i, 'history title');
      const links = await page.evaluate(() => {
        const section = document.querySelector('[data-testid="history"]');
        if (!section) return [];
        return Array.from(section.querySelectorAll('[data-testid^="download-"]')).map((el) => {
          const anchor = el.tagName === 'A' ? el : el.querySelector('a[href]');
          return { id: el.getAttribute('data-testid'), tag: el.tagName, href: el.getAttribute('href'), resolved: anchor ? anchor.href : null };
        });
      });
      const byId = new Map(links.map((l) => [l.id, l]));
      for (const channel of ['nightly', 'develop']) {
        const versions = channel === 'nightly' ? NIGHTLY_VERSIONS : DEVELOP_VERSIONS;
        for (const version of versions) {
          const id = `download-${channel}-${version}`;
          const link = byId.get(id);
          ok(link, `history missing ${id}; found ${short(links.map((l) => l.id))}`);
          const build = buildByKey.get(`${channel}|${version}`);
          ok(build, `overview missing build ${channel} ${version}`);
          eq(link.resolved, build.download_url, `${id} href must resolve to build.download_url`);
          ok(link.tag === 'A' || link.resolved, `${id} must be an anchor`);
        }
      }
      const nightlyOrder = links.filter((l) => l.id?.startsWith('download-nightly-')).map((l) => l.id.slice('download-nightly-'.length));
      const developOrder = links.filter((l) => l.id?.startsWith('download-develop-')).map((l) => l.id.slice('download-develop-'.length));
      deepEq(nightlyOrder, NIGHTLY_VERSIONS, 'history nightly order (semver desc)');
      deepEq(developOrder, DEVELOP_VERSIONS, 'history develop order');
      const nightlyIndexes = links.map((l, i) => (l.id?.startsWith('download-nightly-') ? i : -1)).filter((i) => i >= 0);
      const developIndexes = links.map((l, i) => (l.id?.startsWith('download-develop-') ? i : -1)).filter((i) => i >= 0);
      if (nightlyIndexes.length && developIndexes.length) {
        ok(Math.max(...nightlyIndexes) < Math.min(...developIndexes), 'history must list nightly before develop');
      }
    });

    await reporter.check('[browser] history hidden-seed row: 可用 + 未引用 badges, seed source label, GitHub tag link', async () => {
      const info = await page.evaluate(({ id, version, tagUrl }) => {
        const linkEl = document.querySelector(`[data-testid="${id}"]`);
        if (!linkEl) return null;
        let row = linkEl.closest('tr, li, article, [role="row"]');
        if (!row) {
          let node = linkEl.parentElement;
          for (let i = 0; i < 6 && node; i += 1) {
            const t = node.innerText || '';
            if (t.includes(version) && t.length > version.length + 30) { row = node; break; }
            node = node.parentElement;
          }
        }
        const text = ((row?.innerText || '')).replace(/\s+/g, ' ').trim();
        const tagLink = row ? row.querySelector(`a[href="${tagUrl}"]`) : null;
        return { text, hasTagLink: !!tagLink };
      }, { id: `download-nightly-${HIDDEN_SEED}`, version: HIDDEN_SEED, tagUrl: releaseUrl('dsh-v0.3.0-rc.4') });
      ok(info, `history row for ${HIDDEN_SEED} missing`);
      includes(info.text, '可用', 'hidden seed status badge');
      matches(info.text, /未引用|未被.*引用|never-referenced|unreferenced/i, 'hidden seed feed-state badge');
      matches(info.text, /seed|种子|社区/i, 'hidden seed source label');
      ok(info.hasTagLink, `hidden seed row must link to ${releaseUrl('dsh-v0.3.0-rc.4')} (row=${short(info.text)})`);
    });

    await reporter.check('[browser] hidden-builds: all unreferenced builds, download links, probe + GitHub hint explanation', async () => {
      const text = await sectionText('hidden-builds');
      matches(text, /未引用构建|Unreferenced builds/i, 'hidden-builds title');
      for (const version of HIDDEN_BUILD_VERSIONS) includes(text, version, `hidden build ${version}`);
      matches(text, /探测|probe/i, 'hidden discovery explanation');
      matches(text, /GitHub|提示|hint/i, 'hidden GitHub hint explanation');
      const hrefs = await page.evaluate(() => {
        const section = document.querySelector('[data-testid="hidden-builds"]');
        return section ? Array.from(section.querySelectorAll('a[href]')).map((a) => a.href) : [];
      });
      for (const version of HIDDEN_BUILD_VERSIONS) {
        const build = buildByKey.get(`nightly|${version}`);
        ok(build, `overview missing hidden build ${version}`);
        ok(hrefs.includes(build.download_url), `hidden-builds must link ${version} to ${build.download_url} (anchors=${short(hrefs)})`);
      }
    });

    await reporter.check('[browser] github-releases: tags, rc.5 unpublished, alpha.1 lag 6.4h + dated build, links, no-assets note', async () => {
      const text = await sectionText('github-releases');
      matches(text, /GitHub\s*发版对照|GitHub.*(发版|release)/i, 'github-releases title');
      const tagPositions = RELEASES.map((r) => ({ tag: r.tag, index: text.indexOf(r.tag) })).filter((x) => x.index >= 0).toSorted((a, b) => a.index - b.index);
      for (const rel of RELEASES) includes(text, rel.tag, `release tag ${rel.tag}`);
      const slices = {};
      for (let i = 0; i < tagPositions.length; i += 1) {
        const end = i + 1 < tagPositions.length ? tagPositions[i + 1].index : text.length;
        slices[tagPositions[i].tag] = text.slice(tagPositions[i].index, end);
      }
      matches(slices['dsh-v0.3.0-rc.5'] ?? '', /未发布|not published/i, 'rc.5 must be marked unpublished');
      const alphaSlice = slices['dsh-v0.4.0-alpha.1'] ?? '';
      matches(alphaSlice, /6\.4\s*(小时|h|hours)/i, 'alpha.1 lag_hours formatting');
      includes(alphaSlice, PROBE_BUILD, 'alpha.1 dated build');
      matches(alphaSlice, /2026[-/.]12[-/.]23/, 'alpha.1 publish date');
      matches(alphaSlice, /已发布|Linux|AppImage/i, 'alpha.1 linux_appimage marker');
      matches(text, /assets|资产|附件/i, 'no-assets note');
      matches(text, /预发布|prerelease|pre-release/i, 'prerelease badge');
      const hrefs = await page.evaluate(() => {
        const section = document.querySelector('[data-testid="github-releases"]');
        return section ? Array.from(section.querySelectorAll('a[href]')).map((a) => a.href) : [];
      });
      for (const rel of RELEASES) ok(hrefs.includes(releaseUrl(rel.tag)), `github-releases must link to ${releaseUrl(rel.tag)} (anchors=${short(hrefs)})`);
      for (const [channel, version] of [['nightly', ALPHA], ['develop', ALPHA], ['nightly', PROBE_BUILD]]) {
        const build = buildByKey.get(`${channel}|${version}`);
        ok(build, `overview missing build ${channel} ${version}`);
        ok(hrefs.includes(build.download_url), `github-releases must link ${channel} ${version} download (${build.download_url})`);
      }
    });

    await reporter.check('[browser] sources: feed cards (URLs, online, stable 404), ARM64 note, sync summary, KV storage, repo link', async () => {
      const text = await sectionText('sources');
      const hrefs = await page.evaluate(() => Array.from(document.querySelector('[data-testid="sources"]')?.querySelectorAll('a[href]') ?? []).map((a) => a.href));
      for (const channel of ['nightly', 'develop', 'stable']) {
        ok(hrefs.includes(feedUrls[channel]), `sources must link ${channel} feed ${feedUrls[channel]} (anchors=${short(hrefs)})`);
        includes(text, new URL(feedUrls[channel]).pathname, `sources ${channel} feed path`);
      }
      includes(text, '在线', 'feeds online status');
      matches(text, /404\s*未上线|stable[^。]*404/i, 'stable 404 note');
      matches(text, /ARM64/i, 'ARM64 note');
      matches(text, /未上线|未发布|尚未|not published/i, 'ARM64 unpublished note');
      matches(text, /定时任务|scheduled|定时/i, 'scheduled trigger label');
      matches(text, /探测预算|probes?/i, 'probe summary');
      includes(text, '20', 'probe attempted/budget value');
      matches(text, /发现\s*4\s*个构建|found 4/i, 'probes found count');
      matches(text, /新增版本|new versions/i, 'new_versions summary');
      includes(text, 'Cloudflare KV', 'stored source KV');
      const stateDate = new Date(overview.state_updated_at);
      ok(!Number.isNaN(stateDate.getTime()), 'overview.state_updated_at parseable');
      const utcDate = stateDate.toISOString().slice(0, 10);
      const cnDate = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(stateDate);
      const datePattern = new RegExp(`(${utcDate.replaceAll('-', '[-/.]')}|${cnDate.replaceAll('-', '[-/.]')})`);
      matches(text, datePattern, 'last sync time shown');
      ok(hrefs.includes(UPSTREAM_REPO_URL), `sources must link the GitHub repo ${UPSTREAM_REPO_URL} (anchors=${short(hrefs)})`);
    });

    await reporter.check('[browser] discovery hints: hero GitHub 发版记录, hidden-builds 探测 + GitHub 线索 + 公开披露, github-releases dsh-v* 标签', async () => {
      const hero = await sectionText('hero');
      matches(hero, /GitHub\s*发版|GitHub.*发版记录/i, 'hero mention of GitHub releases');
      const hidden = await sectionText('hidden-builds');
      matches(hidden, /探测|probe/i, 'hidden-builds probing explanation');
      matches(hidden, /GitHub|线索|提示/i, 'hidden-builds GitHub hint explanation');
      matches(hidden, /公开披露|披露|种子/i, 'hidden-builds seed/public disclosure mention');
      const releases = await sectionText('github-releases');
      matches(releases, /dsh-v\*|dsh-v|标签|tag/i, 'github-releases dsh-v* tags explanation');
      includes(await cardText('nightly'), 'feed', 'channel cards reference the feed');
    });

    await reporter.check('[browser] footer: 非官方/Unofficial disclaimer, official CDN + GitHub sources, no hosting, links, year, site name', async () => {
      const text = await sectionText('footer');
      includes(text, '非官方', 'footer 非官方');
      matches(text, /Unofficial/i, 'footer Unofficial');
      matches(text, /(不镜像|不分发|不托管|不存储|不会托管|not host|no binaries)/i, 'footer no-hosting statement');
      matches(text, /(官方\s*CDN|official\s*CDN)/i, 'footer official CDN source');
      includes(text, 'GitHub', 'footer GitHub source');
      includes(text, String(new Date().getFullYear()), 'footer current year');
      includes(text, SITE_NAME, 'footer site name');
      const hrefs = await page.evaluate(() => Array.from(document.querySelector('[data-testid="footer"]')?.querySelectorAll('a[href]') ?? []).map((a) => a.href));
      ok(hrefs.includes(UPSTREAM_SITE_URL), `footer must link ${UPSTREAM_SITE_URL} (anchors=${short(hrefs)})`);
      ok(hrefs.includes(UPSTREAM_REPO_URL), `footer must link ${UPSTREAM_REPO_URL} (anchors=${short(hrefs)})`);
    });

    const mobileContext = await browser.newContext({
      viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, colorScheme: 'light', locale: 'zh-CN',
    });
    const mobilePage = await mobileContext.newPage();
    const mobileMonitor = attachMonitor(mobilePage, baseUrl);
    await mobilePage.goto(`${baseUrl}/`, { waitUntil: 'domcontentloaded', timeout: 20000 });
    await reporter.check('[browser] mobile (390x844): rendered + no horizontal overflow at 390px and 360px', async () => {
      await waitForRendered(mobilePage);
      for (const width of [390, 360]) {
        await mobilePage.setViewportSize({ width, height: width === 390 ? 844 : 780 });
        await mobilePage.waitForTimeout(150);
        const metrics = await mobilePage.evaluate(() => ({
          scrollWidth: document.documentElement.scrollWidth,
          bodyScrollWidth: document.body.scrollWidth,
          innerWidth: window.innerWidth,
        }));
        ok(metrics.scrollWidth <= metrics.innerWidth + 1, `documentElement.scrollWidth ${metrics.scrollWidth} > innerWidth ${metrics.innerWidth} at ${width}px`);
        ok(metrics.bodyScrollWidth <= metrics.innerWidth + 1, `body.scrollWidth ${metrics.bodyScrollWidth} > innerWidth ${metrics.innerWidth} at ${width}px`);
      }
      await mobilePage.setViewportSize({ width: 390, height: 844 });
      await mobilePage.waitForTimeout(150);
    });

    const desktopPath = join(screenshotsDir, 'desktop.png');
    const mobilePath = join(screenshotsDir, 'mobile.png');

    await reporter.check('[browser] screenshot desktop.png (viewport 1440x900, fullPage)', async () => {
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.evaluate(() => document.fonts?.ready ?? true);
      await page.waitForTimeout(300);
      await page.screenshot({ path: desktopPath, fullPage: true });
      const info = pngInfo(desktopPath);
      ok(info.isPng, 'desktop.png is not a PNG');
      eq(info.width, 1440, 'desktop.png width');
      ok(info.height >= 900, `desktop.png height ${info.height} < 900`);
      ok(info.size > 10000, `desktop.png suspiciously small (${info.size} bytes)`);
      return `${info.width}x${info.height}, ${info.size} bytes`;
    });

    await reporter.check('[browser] screenshot mobile.png (viewport 390x844, fullPage)', async () => {
      await mobilePage.evaluate(() => window.scrollTo(0, 0));
      await mobilePage.evaluate(() => document.fonts?.ready ?? true);
      await mobilePage.waitForTimeout(300);
      await mobilePage.screenshot({ path: mobilePath, fullPage: true });
      const info = pngInfo(mobilePath);
      ok(info.isPng, 'mobile.png is not a PNG');
      eq(info.width, 390, 'mobile.png width');
      ok(info.height >= 844, `mobile.png height ${info.height} < 844`);
      ok(info.size > 10000, `mobile.png suspiciously small (${info.size} bytes)`);
      return `${info.width}x${info.height}, ${info.size} bytes`;
    });

    await reporter.check('[browser] no console errors (favicon allowed)', async () => {
      const errors = [...desktopMonitor.consoleErrors, ...mobileMonitor.consoleErrors];
      eq(errors.length, 0, `console errors: ${short(errors, 1200)}`);
    });
    await reporter.check('[browser] no uncaught page errors', async () => {
      const errors = [...desktopMonitor.pageErrors, ...mobileMonitor.pageErrors];
      eq(errors.length, 0, `page errors: ${short(errors, 1200)}`);
    });
    await reporter.check('[browser] no failed same-origin requests or HTTP >= 400 (favicon allowed)', async () => {
      const bad = [
        ...desktopMonitor.badResponses, ...mobileMonitor.badResponses,
        ...desktopMonitor.failedRequests, ...mobileMonitor.failedRequests,
      ];
      eq(bad.length, 0, `failed/bad same-origin requests: ${short(bad, 1200)}`);
    });
    await reporter.check('[browser] no cross-origin runtime requests (no external fonts/CDNs/analytics)', async () => {
      const cross = [...desktopMonitor.crossOrigin, ...mobileMonitor.crossOrigin];
      eq(cross.length, 0, `cross-origin requests: ${short(cross, 1200)}`);
    });
    await reporter.check('[browser] overview fetched exactly once on desktop mount (no polling within test window)', async () => {
      ok(desktopMonitor.overviewRequests >= 1, 'overview was never requested by the page');
      eq(desktopMonitor.overviewRequests, 1, 'overview request count');
    });

    await desktopContext.close();
    await mobileContext.close();
  } finally {
    await browser.close().catch(() => {});
  }
  return { skipped: false };
}

function parseArgs(argv) {
  const out = { base: null, screenshots: null };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--base') out.base = argv[++i] ?? null;
    else if (arg.startsWith('--base=')) out.base = arg.slice('--base='.length);
    else if (arg === '--screenshots') out.screenshots = argv[++i] ?? null;
    else if (arg.startsWith('--screenshots=')) out.screenshots = arg.slice('--screenshots='.length);
    else if (arg === '--help' || arg === '-h') { console.log('usage: node tests/browser/smoke.mjs [--base URL] [--screenshots DIR]'); process.exit(0); }
  }
  return out;
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const args = parseArgs(process.argv.slice(2));
  const reporter = createReporter();
  let stack = null;
  let exitCode = 1;
  const cleanup = async () => { if (stack) { try { await stack.stop(); } catch { } stack = null; } };
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.once(signal, () => { cleanup().finally(() => process.exit(130)); });
  }
  try {
    let baseUrl = args.base || process.env.E2E_BASE_URL || null;
    if (!baseUrl) {
      console.log('No --base given; starting hermetic mock upstream + wrangler dev stack...');
      const { startE2EStack } = await import('../e2e/lib/stack.mjs');
      stack = await startE2EStack({ label: 'smoke' });
      baseUrl = stack.baseUrl;
    } else {
      console.log(`Running browser smoke against ${baseUrl}`);
    }
    await runBrowserSmoke({ baseUrl, screenshotsDir: args.screenshots ?? undefined, reporter });
    const { failed } = reporter.summary();
    exitCode = failed ? 1 : 0;
  } catch (err) {
    reporter.fail('[browser] fatal error', err?.stack ?? err?.message ?? String(err));
    reporter.summary();
    exitCode = 1;
  } finally {
    await cleanup();
  }
  process.exit(exitCode);
}
