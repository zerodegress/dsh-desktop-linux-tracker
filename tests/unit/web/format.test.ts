import { describe, expect, it } from 'vitest';
import {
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
} from '../../../src/web/lib/format';

describe('frontend formatters', () => {
  it('formats byte sizes as MiB plus raw bytes', () => {
    expect(formatBytes(411320769)).toBe('392.3 MiB · 411,320,769 B');
    expect(formatBytes(0)).toBe('0.0 MiB · 0 B');
    expect(formatBytes(null)).toBe('—');
    expect(formatBytes(undefined)).toBe('—');
  });

  it('formats counts and staging percentages', () => {
    expect(formatCount(1234)).toBe('1,234');
    expect(formatCount(null)).toBe('—');
    expect(formatStaging(100)).toBe('100%');
    expect(formatStaging(null)).toBe('—');
  });

  it('formats timestamps in Asia/Shanghai with UTC+8 label', () => {
    const formatted = formatDateTime('2026-12-23T13:24:42.988Z');
    expect(formatted).toContain('2026');
    expect(formatted).toContain('21:24:42');
    expect(formatted).toContain('(UTC+8)');
    expect(formatDateTime(null)).toBe('—');
    expect(formatDateTime('not-a-date')).toBe('—');
  });

  it('formats CDN lag relative to GitHub release time', () => {
    expect(formatLagHours(6.4)).toBe('CDN 晚于 Release 6.4 小时');
    expect(formatLagHours(-2.5)).toBe('CDN 早于 Release 2.5 小时');
    expect(formatLagHours(0)).toBe('与 Release 基本同步');
    expect(formatLagHours(60)).toBe('CDN 晚于 Release 2.5 天');
    expect(formatLagHours(null)).toBe('未知');
  });

  it('shortens SHA-512 values while keeping head and tail', () => {
    const sha = 'CAFqdnhiWgK2kc3AyopoNbNhp0RpfJhr3eZT35i9WPnNhTOGW0/y5cyw4o7jgvZoKzpeaI7vHujshUgEdvAU4A==';
    expect(shortenSha(sha)).toBe('CAFqdnhiWgK2kc3A…dvAU4A==');
    expect(shortenSha(null)).toBe('—');
  });

  it('maps channel, feed, source and status labels', () => {
    expect(channelTitle('nightly')).toBe('Nightly');
    expect(channelTitle('develop')).toBe('Develop');
    expect(trackedChannelLabel('stable')).toBe('Stable');
    expect(sourceLabel('feed')).toBe('官方更新源');
    expect(sourceLabel('github-tag')).toBe('GitHub Tag');
    expect(sourceLabel('github-issue')).toBe('GitHub Issue/PR');
    expect(sourceLabel('seed')).toBe('公开披露种子');
    expect(sourceLabel('probe')).toBe('命名规则探测');
    expect(feedStatusLabel('ok')).toBe('在线');
    expect(feedStatusLabel('missing')).toBe('404 未上线');
    expect(feedStatusLabel('error')).toBe('抓取失败');
    expect(statusLabel('available', 200)).toBe('可用 · HTTP 200');
    expect(statusLabel('missing', 404)).toBe('不可用 · HTTP 404');
    expect(statusLabel('unknown')).toBe('未验证');
    expect(feedStateLabel('current')).toBe('feed 当前指向');
    expect(feedStateLabel('stale')).toBe('历史 feed');
    expect(feedStateLabel('never-referenced')).toBe('未被 feed 引用');
    expect(triggerLabel('scheduled')).toBe('定时任务');
    expect(triggerLabel('request')).toBe('请求触发');
    expect(buildStatusTone('available')).toBe('success');
    expect(buildStatusTone('missing')).toBe('danger');
    expect(feedStateTone('never-referenced')).toBe('warning');
    expect(feedStatusTone('ok')).toBe('success');
  });
});
