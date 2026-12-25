# DSH Linux Tracker

Unofficial community tracker for DeepSeek Harness (dsh) Linux x86_64 AppImage builds published on the official CDN, correlated with GitHub releases and exposed through version/download redirect APIs.

> Unofficial project, not affiliated with DeepSeek. All downloads are HTTP 302 redirects to the official CDN; no binaries are hosted or mirrored here.

## Requirements

Node.js >= 22.19 and pnpm 12.

## Usage

```bash
pnpm install
pnpm run dev        # build the web UI and start wrangler dev on http://127.0.0.1:8787
pnpm run check      # oxlint + typecheck + unit tests + build
pnpm run test:e2e   # hermetic end-to-end tests (mock upstream + wrangler dev + Chromium)
pnpm run test:live  # live smoke test against the official CDN and GitHub API
pnpm run deploy     # build and deploy with wrangler
```

Before deploying, create a KV namespace and replace the placeholder id bound as `TRACKER_KV` in `wrangler.jsonc`. Optional: set a GitHub token with `wrangler secret put GITHUB_TOKEN`.

## API

```text
GET /v1/dsh-desktop/linux-x86_64/appimage/{dev|nightly}/latest
GET /v1/dsh-desktop/linux-x86_64/appimage/{dev|nightly}/download/latest
GET /v1/dsh-desktop/linux-x86_64/appimage/{dev|nightly}/download/{version}
GET /v1/dsh-desktop/linux-x86_64/appimage/{dev|nightly}/versions
GET /v1/dsh-desktop/linux-x86_64/appimage/overview
GET /v1/health
```

`{dev}` is an alias of `develop`. `latest` returns the version as `text/plain` by default; use `?format=json` or `Accept: application/json` for metadata. `download/*` endpoints answer `302` with a `Location` pointing at the official CDN (old tracked versions included).
