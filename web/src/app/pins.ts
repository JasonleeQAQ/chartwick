import { commands } from '../core/commands';
import { prefs } from '../core/store';
import { DEFAULT_INTERVALS } from '../core/time';

/** Intervals with their own button in the top bar */
export const pinned = (): string[] => [...prefs.get<readonly string[]>('intervals', DEFAULT_INTERVALS)];

/** Chart types with their own button in the top bar. Their commands may still be on their way. */
export const pinnedTypes = (): string[] => prefs.get<string[]>('chartTypes', []).filter((id) => commands.more || commands.get(`chart.type.${id}`));

