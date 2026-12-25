import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const FIXTURES_DIR = fileURLToPath(new URL('../../fixtures/e2e/', import.meta.url));
export const MOCK_CDN_PREFIX = '/dsh-desk';
export const MOCK_REPO = 'deepseek-ai/deepseek-harness';
export const FEED_ETAG = '"dsh-feed-20261223"';
export const FEED_LAST_MODIFIED = '2026-12-23T13:25:10Z';

const FEEDS = {
  'nightly-linux.yml': 'feeds/nightly-linux.yml',
  'develop-linux.yml': 'feeds/develop-linux.yml',
};

function toHttpDate(iso) {
  return new Date(iso).toUTCString();
}

export async function startMockUpstream({ fixturesDir = FIXTURES_DIR } = {}) {
  const appimages = JSON.parse(readFileSync(join(fixturesDir, 'cdn/appimages.json'), 'utf8')).paths;
  const releases = JSON.parse(readFileSync(join(fixturesDir, 'github/releases.json'), 'utf8'));
  const tags = JSON.parse(readFileSync(join(fixturesDir, 'github/tags.json'), 'utf8'));
  const searchIssues = JSON.parse(readFileSync(join(fixturesDir, 'github/search-issues.json'), 'utf8'));
  const feedTemplates = Object.fromEntries(
    Object.entries(FEEDS).map(([name, rel]) => [name, readFileSync(join(fixturesDir, rel), 'utf8')]),
  );

  const requests = [];
  const unavailable = new Set();
  let origin = '';

  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://mock.invalid');
    const pathname = url.pathname;
    const method = req.method ?? 'GET';
    requests.push({
      method,
      path: pathname,
      query: Object.fromEntries(url.searchParams.entries()),
      search: url.search,
      headers: Object.fromEntries(Object.entries(req.headers).map(([k, v]) => [k, Array.isArray(v) ? v.join(', ') : String(v ?? '')])),
      at: Date.now(),
    });

    const send = (status, headers, body = '') => {
      const buf = Buffer.from(body);
      const allHeaders = { ...headers };
      if (method !== 'HEAD') allHeaders['Content-Length'] = String(buf.length);
      else if (allHeaders['Content-Length'] === undefined) allHeaders['Content-Length'] = String(buf.length);
      res.writeHead(status, allHeaders);
      res.end(method === 'HEAD' ? undefined : buf);
    };

    const sendJson = (status, value, headers = {}) => {
      send(status, { 'Content-Type': 'application/json; charset=utf-8', ...headers }, JSON.stringify(value));
    };

    if (unavailable.has(pathname)) {
      send(404, { 'Content-Type': 'text/plain; charset=utf-8' }, 'Not Found');
      return;
    }

    if (pathname.startsWith(`${MOCK_CDN_PREFIX}/feeds/linux-x64/`)) {
      const name = pathname.slice(`${MOCK_CDN_PREFIX}/feeds/linux-x64/`.length);
      if ((method === 'GET' || method === 'HEAD') && name in feedTemplates) {
        const body = feedTemplates[name].replaceAll('{{MOCK_ORIGIN}}', origin);
        send(200, {
          'Content-Type': 'text/yaml; charset=utf-8',
          'ETag': FEED_ETAG,
          'Last-Modified': toHttpDate(FEED_LAST_MODIFIED),
          'Cache-Control': 'no-cache',
        }, body);
        return;
      }
      send(404, { 'Content-Type': 'application/xml; charset=utf-8' }, '<Error><Code>NoSuchKey</Code></Error>');
      return;
    }

    if (pathname.startsWith(`${MOCK_CDN_PREFIX}/bin/`)) {
      const meta = appimages[pathname];
      if (meta && (method === 'GET' || method === 'HEAD')) {
        const headers = {
          'Content-Type': 'application/octet-stream',
          'ETag': meta.etag,
          'Last-Modified': toHttpDate(meta.lastModified),
          'Accept-Ranges': 'bytes',
        };
        if (method === 'HEAD') {
          send(200, { ...headers, 'Content-Length': String(meta.size) });
        } else {
          send(200, headers, `MOCK-APPIMAGE-BYTES:${pathname}\n`);
        }
        return;
      }
      send(404, { 'Content-Type': 'application/xml; charset=utf-8' }, '<Error><Code>NoSuchKey</Code></Error>');
      return;
    }

    if (pathname === `/repos/${MOCK_REPO}/releases`) {
      if (method !== 'GET' && method !== 'HEAD') { sendJson(405, { message: 'Method Not Allowed' }); return; }
      const page = Number(url.searchParams.get('page') ?? '1');
      if (page === 1 && req.headers['if-none-match'] === '"gh-releases-page-1"') {
        send(304, { 'ETag': '"gh-releases-page-1"' });
        return;
      }
      sendJson(200, page > 1 ? [] : releases, { 'ETag': '"gh-releases-page-1"' });
      return;
    }
    if (pathname === `/repos/${MOCK_REPO}/tags`) {
      if (method !== 'GET' && method !== 'HEAD') { sendJson(405, { message: 'Method Not Allowed' }); return; }
      const page = Number(url.searchParams.get('page') ?? '1');
      sendJson(200, page > 1 ? [] : tags, { 'ETag': '"gh-tags-page-1"' });
      return;
    }
    if (pathname === '/search/issues') {
      if (method !== 'GET' && method !== 'HEAD') { sendJson(405, { message: 'Method Not Allowed' }); return; }
      sendJson(200, searchIssues);
      return;
    }
    if (pathname.startsWith('/repos/') || pathname.startsWith('/search/')) {
      sendJson(404, { message: 'Not Found', documentation_url: 'https://docs.github.com/rest' });
      return;
    }

    send(404, { 'Content-Type': 'text/plain; charset=utf-8' }, 'Not Found');
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(undefined));
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('mock upstream did not bind');
  origin = `http://127.0.0.1:${address.port}`;

  return {
    origin,
    cdnBase: `${origin}${MOCK_CDN_PREFIX}`,
    fixturesDir,
    requests,
    appimages,
    feedLastModified: FEED_LAST_MODIFIED,
    feedEtag: FEED_ETAG,
    setUnavailable(path, value = true) {
      if (value) unavailable.add(path); else unavailable.delete(path);
    },
    resetRequests() { requests.length = 0; },
    async close() {
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(() => resolve(undefined)));
    },
  };
}
