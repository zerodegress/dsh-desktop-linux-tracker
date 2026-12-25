import { bindings, defineConfig, triggers } from "cf/config";

function setting(name: string, fallback: string): string {
  return process.env[name] ?? fallback;
}

const kvId = setting("TRACKER_KV_ID", "00000000000000000000000000000000");

export default defineConfig({
  worker: {
    name: "dsh-desktop-linux-tracker",
    compatibilityDate: "2026-12-01",
    entrypoint: "src/worker/index.ts",
    workersDev: true,
    observability: {
      enabled: true,
    },
    assets: {
      notFoundHandling: "single-page-application",
      runWorkerFirst: ["/v1/*"],
    },
    triggers: [
      triggers.scheduled({
        schedule: "*/30 * * * *",
      }),
    ],
    env: {
      CDN_BASE_URL: bindings.text(setting("TRACKER_CDN_BASE_URL", "https://download.deepseek.com/dsh-desk")),
      GITHUB_API_ORIGIN: bindings.text(setting("TRACKER_GITHUB_API_ORIGIN", "https://api.github.com")),
      GITHUB_REPO: bindings.text(setting("TRACKER_GITHUB_REPO", "deepseek-ai/deepseek-harness")),
      PROBE_BUDGET: bindings.text(setting("TRACKER_PROBE_BUDGET", "20")),
      ISSUE_SEARCH: bindings.text(setting("TRACKER_ISSUE_SEARCH", "1")),
      RELEASE_MIN_DATE: bindings.text(setting("TRACKER_RELEASE_MIN_DATE", "2026-12-15T00:00:00.000Z")),
      TRACKER_KV: bindings.kv({
        id: kvId,
      }),
      ASSETS: bindings.assets(),
    },
  },
});
