import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { AppState } from '../net/types';
import { mergeState } from './merge';
import { normalizeState, Store, type StateApi } from './store';
import { unsaved } from './unsaved';
import { takeUnsaved } from './unsaved-left';
import { waiting } from './waiting';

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
  waiting.parts.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const left = (): string[] => Object.keys(localStorage);

function opened(put: StateApi['put']): Store {
  const s = new Store();
  s.useMerge(mergeState, takeUnsaved);
  s.init(structuredClone(base), { put, id: 'tab' });
  return s;
}

it('a damaged entry goes, and the others are still read', () => {
  localStorage.setItem('chartwick.unsaved.a', '{"base":');
  unsaved.keep('b', { base, state: wide(2) });
  expect(takeUnsaved('')).toHaveLength(1);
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
  expect(takeUnsaved('').map((u) => u.state.prefs.width)).toEqual([3]);
});

it('a change that was on its way when the page closed is done again only when it did not arrive', async () => {
  const later = (tag: string, width: number, sent = 'e-1', up = true): unknown => {
    const a = new Store();
    a.useMerge(mergeState, takeUnsaved);
    a.init({ ...structuredClone(base), tag: sent }, { put: () => new Promise(() => undefined), id: 'tab', arrives: () => up });
    a.update((d) => void (d.prefs.width = 2));
    a.flush();
    a.reset();
    const next = new Store();
    next.useMerge(mergeState, takeUnsaved);
    next.init({ ...wide(width), tag }, { put: () => new Promise(() => undefined), id: 'next' });
    const got = next.get().prefs.width;
    next.reset();
    for (const k of left()) localStorage.removeItem(k);
    return got;
  };
  expect(later('e-1', 1)).toBe(2); // it never arrived
  expect(later('e-2', 1)).toBe(2); // refused because of the one save since
  expect(later('e-5', 1)).toBe(1); // arrived, and changed back on another device
  expect(later('f-9', 1)).toBe(1);
  expect(later('e-5', 1, 'e-1', false)).toBe(2); // there was no connection
});

it('a change that was not sent before the page closed is done again, whatever was saved since', async () => {
  const onWay: AppState[] = [];
  const a = new Store();
  a.useMerge(mergeState, takeUnsaved);
  a.init({ ...structuredClone(base), tag: 'e-1' }, { put: (x) => (onWay.push(x), new Promise(() => undefined)), id: 'tab', arrives: (x) => onWay.includes(x) });
  a.update((d) => void (d.prefs.width = 2));
  await vi.advanceTimersByTimeAsync(300);
  a.update((d) => void (d.prefs.height = 5)); // while the first is on its way
  a.flush();
  a.reset();
  expect(onWay).toHaveLength(1);
  expect(takeUnsaved('e-9')).toMatchObject([{ state: { prefs: { width: 2, height: 5 } } }]);
});

it('what could not be saved is forgotten after a month', () => {
  unsaved.keep('b', { base, state: wide(2) });
  vi.setSystemTime(Date.now() + 29 * 86_400_000);
  expect(takeUnsaved('')).toHaveLength(1);
  unsaved.keep('b', { base, state: wide(2) });
  vi.setSystemTime(Date.now() + 31 * 86_400_000);
  expect(takeUnsaved('')).toEqual([]);
  expect(left()).toEqual([]);
});
