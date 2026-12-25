import type { BuildFeedState, BuildSource, BuildStatus, Channel, FeedStatus } from '../../shared/types';

export type BadgeTone = 'accent' | 'neutral' | 'success' | 'warning' | 'danger' | 'info';

const NUMBER_FORMAT = new Intl.NumberFormat('en-US');
const DATE_TIME_FORMAT = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});

export const CHANNEL_META: Record<Channel, { title: string; label: string; description: string; tone: BadgeTone }> = {
  nightly: {
    title: 'Nightly',
    label: '每日构建',
    description: 'nightly-linux.yml 更新源当前指向的构建。',
    tone: 'accent',
  },
  develop: {
    title: 'Develop',
    label: '开发版',
    description: 'develop-linux.yml 更新源当前指向的构建；与 Nightly 同版本时 SHA-512 一致。',
    tone: 'info',
  },
};

const TRACKED_CHANNEL_LABELS: Record<string, string> = {
  nightly: 'Nightly',
  develop: 'Develop',
  stable: 'Stable',
};

export function channelTitle(channel: Channel): string {
  return CHANNEL_META[channel].title;
}

export function trackedChannelLabel(channel: string): string {
  return TRACKED_CHANNEL_LABELS[channel] ?? channel;
}

export function formatCount(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  return NUMBER_FORMAT.format(value);
}

export function formatBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes)) return '—';
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB · ${NUMBER_FORMAT.format(bytes)} B`;
}

export function formatDateTime(value: string | null | undefined): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return `${DATE_TIME_FORMAT.format(date)} (UTC+8)`;
}

function formatDurationHours(hours: number): string {
  if (hours >= 48) return `${Number((hours / 24).toFixed(1))} 天`;
  return `${Number(hours.toFixed(2))} 小时`;
}

export function formatLagHours(hours: number | null | undefined): string {
  if (hours === null || hours === undefined || !Number.isFinite(hours)) return '未知';
  if (Math.abs(hours) < 0.01) return '与 Release 基本同步';
  const duration = formatDurationHours(Math.abs(hours));
  return hours > 0 ? `CDN 晚于 Release ${duration}` : `CDN 早于 Release ${duration}`;
}

export function shortenSha(sha: string | null | undefined): string {
  if (!sha) return '—';
  if (sha.length <= 26) return sha;
  return `${sha.slice(0, 16)}…${sha.slice(-8)}`;
}

export function formatStaging(percentage: number | null | undefined): string {
  if (percentage === null || percentage === undefined || !Number.isFinite(percentage)) return '—';
  return `${Number(percentage.toFixed(2))}%`;
}

export function statusLabel(status: BuildStatus, httpStatus?: number | null): string {
  const suffix = typeof httpStatus === 'number' ? ` · HTTP ${httpStatus}` : '';
  switch (status) {
    case 'available':
      return `可用${suffix}`;
    case 'missing':
      return `不可用${suffix}`;
    case 'error':
      return '校验出错';
    case 'unknown':
      return '未验证';
    default:
      return '未知';
  }
}

export function buildStatusTone(status: BuildStatus): BadgeTone {
  if (status === 'available') return 'success';
  if (status === 'missing') return 'danger';
  if (status === 'error') return 'danger';
  return 'neutral';
}

export function feedStateLabel(state: BuildFeedState): string {
  if (state === 'current') return 'feed 当前指向';
  if (state === 'stale') return '历史 feed';
  return '未被 feed 引用';
}

export function feedStateTone(state: BuildFeedState): BadgeTone {
  if (state === 'current') return 'accent';
  if (state === 'stale') return 'neutral';
  return 'warning';
}

export function sourceLabel(source: BuildSource): string {
  switch (source) {
    case 'feed':
      return '官方更新源';
    case 'github-tag':
      return 'GitHub Tag';
    case 'github-issue':
      return 'GitHub Issue/PR';
    case 'seed':
      return '公开披露种子';
    case 'probe':
      return '命名规则探测';
    default:
      return source;
  }
}

export function feedStatusLabel(status: FeedStatus): string {
  if (status === 'ok') return '在线';
  if (status === 'missing') return '404 未上线';
  return '抓取失败';
}

export function feedStatusTone(status: FeedStatus): BadgeTone {
  if (status === 'ok') return 'success';
  if (status === 'missing') return 'neutral';
  return 'danger';
}

export function triggerLabel(trigger: string): string {
  if (trigger === 'scheduled') return '定时任务';
  if (trigger === 'request') return '请求触发';
  if (trigger === 'manual') return '手动触发';
  return trigger;
}
