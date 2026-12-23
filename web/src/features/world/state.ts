import type { Unsub } from '../../core/events';
import { prefs } from '../../core/store';
import { readView, type WorldView } from './model';

const KEY = 'markets.world';

/** What the overview shows, on every device */
export const view = {
  get: (): WorldView => readView(prefs.get<unknown>(KEY, undefined)),
  set: (part: Partial<WorldView>): void => prefs.set(KEY, { ...view.get(), ...part }),
  on: (fn: () => void): Unsub => prefs.on(KEY, fn),
};
