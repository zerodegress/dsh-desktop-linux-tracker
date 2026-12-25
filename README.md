# DSH Linux Tracker

Unofficial community tracker for DeepSeek Harness (dsh) Linux x86_64 AppImage builds published on the official CDN, correlated with GitHub releases and exposed through version/download redirect APIs.

> Unofficial project, not affiliated with DeepSeek. All downloads are HTTP 302 redirects to the official CDN; no binaries are hosted or mirrored here.

## Requirements

Node.js >= 22.19 and pnpm 12.

## Usage

```bash
pnpm install
pnpm run dev        # start cf dev (Vite dev server + Worker; prints the local URL)
pnpm run check      # oxlint + typecheck + unit tests + build
pnpm run test:e2e   # hermetic end-to-end tests (mock upstream + cf dev + Chromium)
pnpm run test:live  # live smoke test against the official CDN and GitHub API
pnpm run deploy     # build and deploy with cf
```

Before deploying, sign in with `cf auth login` (or set `CLOUDFLARE_API_TOKEN`), create a KV namespace with `cf kv namespaces create --title TRACKER_KV`, and pass its id as `TRACKER_KV_ID` when deploying (the config keeps a placeholder fallback). Optional: set a GitHub token with `echo "$GITHUB_TOKEN" | cf workers secrets update GITHUB_TOKEN --worker dsh-desktop-linux-tracker --type secret_text`.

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
