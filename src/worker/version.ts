import { rcompare, valid } from 'semver';
import type { Channel } from '../shared/types';

export const CHANNEL_SEQUENCE: readonly Channel[] = ['nightly', 'develop'];

export function channelOrder(channel: Channel): number {
  return channel === 'nightly' ? 0 : 1;
}

export function compareVersionsDesc(a: string, b: string): number {
  if (a === b) return 0;
  const av = valid(a);
  const bv = valid(b);
  if (av !== null && bv !== null) return rcompare(av, bv);
  return a < b ? 1 : -1;
}

export function sortBuildsBySemverDesc<T extends { version: string }>(builds: readonly T[]): T[] {
  return builds.toSorted((a, b) => compareVersionsDesc(a.version, b.version));
}

export function isValidSemver(value: string): boolean {
  return valid(value) !== null;
}
