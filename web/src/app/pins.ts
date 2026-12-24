import { commands } from '../core/commands';
import { prefs } from '../core/store';
import { DEFAULT_INTERVALS, intervalSeconds } from '../core/time';

/** Intervals with their own button in the top bar */
export const pinned = (): string[] => [...prefs.get<readonly string[]>('intervals', DEFAULT_INTERVALS)];

/** Chart types with their own button in the top bar. Their commands may still be on their way. */
export const pinnedTypes = (): string[] => prefs.get<string[]>('chartTypes', []).filter((id) => commands.more || commands.get(`chart.type.${id}`));

export const sortIntervals = (list: string[]): string[] => list.sort((a, b) => intervalSeconds(a) - intervalSeconds(b));

export function togglePin(tf: string): void {
  const now = pinned();
  prefs.set('intervals', now.includes(tf) ? now.filter((x) => x !== tf) : sortIntervals([...now, tf]));
}

export function togglePinType(id: string): void {
  const now = pinnedTypes();
  prefs.set('chartTypes', now.includes(id) ? now.filter((x) => x !== id) : [...now, id]);
}
