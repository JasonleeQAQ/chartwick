import { prefs } from '../core/store';
import { intervalSeconds } from '../core/time';
import { pinned, pinnedTypes } from './pins';

export const sortIntervals = (list: string[]): string[] => list.sort((a, b) => intervalSeconds(a) - intervalSeconds(b));

export function togglePin(tf: string): void {
  const now = pinned();
  prefs.set('intervals', now.includes(tf) ? now.filter((x) => x !== tf) : sortIntervals([...now, tf]));
}

export function togglePinType(id: string): void {
  const now = pinnedTypes();
  prefs.set('chartTypes', now.includes(id) ? now.filter((x) => x !== id) : [...now, id]);
}
