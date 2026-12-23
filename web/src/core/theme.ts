import type { Theme } from '../net/types';
import type { Unsub } from './events';
import { prefs } from './store';

const system = window.matchMedia('(prefers-color-scheme: light)');

/** Does the theme come from the system? */
export const followsSystem = (): boolean => prefs.get<string>('theme', 'dark') === 'auto';

export function currentTheme(): Theme {
  const want = prefs.get<string>('theme', 'dark');
  return want === 'light' || (want === 'auto' && system.matches) ? 'light' : 'dark';
}

/** The user chose another one, or the system changed its own. */
export function onTheme(fn: () => void): Unsub {
  const off = prefs.on('theme', fn);
  const change = (): void => void (followsSystem() && fn());
  system.addEventListener('change', change);
  return () => {
    off();
    system.removeEventListener('change', change);
  };
}
