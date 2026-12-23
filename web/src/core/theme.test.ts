// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Listener = () => void;

/** The system's own choice, as a page sees it. */
const system = { matches: false, listeners: new Set<Listener>() };
vi.stubGlobal('matchMedia', () => ({
  get matches() {
    return system.matches;
  },
  addEventListener: (_: string, fn: Listener) => system.listeners.add(fn),
  removeEventListener: (_: string, fn: Listener) => system.listeners.delete(fn),
}));
const choose = (light: boolean): void => {
  system.matches = light;
  system.listeners.forEach((fn) => fn());
};

const { currentTheme, followsSystem, onTheme } = await import('./theme');
const { prefs } = await import('./store');

describe('theme', () => {
  beforeEach(() => {
    prefs.set('theme', 'dark');
    system.matches = false;
  });

  it('is what the user chose, whatever the system says', () => {
    choose(true);
    expect(currentTheme()).toBe('dark');
    prefs.set('theme', 'light');
    choose(false);
    expect(currentTheme()).toBe('light');
    expect(followsSystem()).toBe(false);
  });

  it('follows the system when asked to, and tells of each change until nobody listens', () => {
    const seen: string[] = [];
    const off = onTheme(() => seen.push(currentTheme()));
    choose(true);
    expect(seen).toEqual([]);
    prefs.set('theme', 'auto');
    choose(false);
    choose(true);
    expect(seen).toEqual(['light', 'dark', 'light']);
    off();
    choose(false);
    expect(seen).toHaveLength(3);
    expect(system.listeners.size).toBe(0);
  });
});
