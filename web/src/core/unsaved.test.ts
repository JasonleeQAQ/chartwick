import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { AppState } from '../net/types';
import { mergeState } from './merge';
import { normalizeState, Store, type StateApi } from './store';
import { unsaved } from './unsaved';

const base = normalizeState({ prefs: { width: 1 } });
const wide = (width: number): AppState => normalizeState({ prefs: { width } });

beforeEach(() => {
  vi.useFakeTimers();
  const kept = Object.create({
    getItem: (k: string) => (Object.hasOwn(kept, k) ? kept[k] : null),
    setItem: (k: string, v: string) => void (kept[k] = v),
    removeItem: (k: string) => void delete kept[k],
  }) as Record<string, string>;
  vi.stubGlobal('localStorage', kept);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const left = (): string[] => Object.keys(localStorage);

function opened(put: StateApi['put']): Store {
  const s = new Store();
  s.useMerge(mergeState);
  s.init(structuredClone(base), { put, id: 'tab' });
  return s;
}

it('a damaged entry goes, and the others are still read', () => {
  localStorage.setItem('chartwick.unsaved.a', '{"base":');
  unsaved.keep('b', { base, state: wide(2) });
  expect(unsaved.take()).toHaveLength(1);
  expect(left()).toEqual([]);
});

it('signing out waits for the last change, which then is not left in the browser', async () => {
  let arrived = 0;
  const s = opened(async (x) => {
    await new Promise((r) => setTimeout(r, 400));
    arrived = x.prefs.width as number;
    return undefined;
  });
  s.update((d) => void (d.prefs.width = 2));
  await vi.advanceTimersByTimeAsync(300);
  s.update((d) => void (d.prefs.width = 3)); // while the first is on its way
  const done = s.saved().then(() => s.reset());
  await vi.advanceTimersByTimeAsync(2000);
  await done;
  expect(arrived).toBe(3);
  expect(left()).toEqual([]);
});

it('signing out does not wait for ever, and what could not be saved stays', async () => {
  const s = opened(() => Promise.reject(new TypeError('Failed to fetch')));
  s.update((d) => void (d.prefs.width = 2));
  let out = false;
  void s.saved().then(() => (out = true));
  await vi.advanceTimersByTimeAsync(3100);
  expect(out).toBe(true);
  expect(left()).toEqual(['chartwick.unsaved.tab']);
});

it('a change made while an older one is saved survives the end of the page', async () => {
  const s = opened(() => new Promise((r) => setTimeout(() => r(undefined), 400)));
  s.update((d) => void (d.prefs.width = 2));
  await vi.advanceTimersByTimeAsync(300);
  s.update((d) => void (d.prefs.width = 3));
  s.flush();
  s.reset();
  await vi.advanceTimersByTimeAsync(1000);
  expect(unsaved.take().map((u) => u.state.prefs.width)).toEqual([3]);
});
