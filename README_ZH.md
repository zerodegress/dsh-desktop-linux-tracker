# DSH Linux Tracker

非官方社区追踪站点：持续跟踪 DeepSeek Harness（dsh）在官方 CDN 上发布的 Linux x86_64 AppImage，对照 GitHub 发版记录，并提供版本号与下载跳转 API。

> 非官方项目，与 DeepSeek 无关联。所有下载都是指向官方 CDN 的 HTTP 302 跳转，本站不托管、不镜像任何二进制文件。

## 环境要求

Node.js >= 22.19 与 pnpm 12。

## 使用

```bash
pnpm install
pnpm run dev        # 启动 cf dev（Vite 开发服务器 + Worker，自动打印本地地址）
pnpm run check      # oxlint + typecheck + 单元测试 + 构建
pnpm run test:e2e   # 离线端到端测试（mock 上游 + cf dev + Chromium）
pnpm run test:live  # 对真实官方 CDN 与 GitHub API 的活体冒烟
pnpm run deploy     # 构建并部署到 Cloudflare Workers
```

部署前需用 `cf auth login` 登录（或设置 `CLOUDFLARE_API_TOKEN`），用 `cf kv namespaces create --title TRACKER_KV` 创建 KV namespace，并把 `cloudflare.config.ts` 中 `TRACKER_KV` 的占位 id 替换为真实 id；可选：用 `echo "$GITHUB_TOKEN" | cf workers secrets update GITHUB_TOKEN --worker dsh-desktop-linux-tracker --type secret_text` 配置 GitHub Token。

## API

```text
GET /v1/dsh-desktop/linux-x86_64/appimage/{dev|nightly}/latest
GET /v1/dsh-desktop/linux-x86_64/appimage/{dev|nightly}/download/latest
GET /v1/dsh-desktop/linux-x86_64/appimage/{dev|nightly}/download/{version}
GET /v1/dsh-desktop/linux-x86_64/appimage/{dev|nightly}/versions
GET /v1/dsh-desktop/linux-x86_64/appimage/overview
GET /v1/health
```

`{dev}` 是 `develop` 的别名。`latest` 默认以 `text/plain` 返回版本号；加 `?format=json` 或 `Accept: application/json` 可获取元数据。`download/*` 返回 `302`，`Location` 指向官方 CDN（包含历史追踪到的旧版本）。
