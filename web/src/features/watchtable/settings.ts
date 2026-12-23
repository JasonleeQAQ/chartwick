import type { Unsub } from '../../core/events';
import { prefs } from '../../core/store';
import { readTable, type TableSettings } from './model';

const KEY = 'watch.wide';

export const tableSettings = {
  get: (): TableSettings => readTable(prefs.get<unknown>(KEY, undefined)),
  set: (part: Partial<TableSettings>): void => prefs.set(KEY, { ...tableSettings.get(), ...part }),
  on: (fn: () => void): Unsub => prefs.on(KEY, fn),
};
