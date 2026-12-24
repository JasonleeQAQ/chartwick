import { beforeEach, expect, it, vi } from 'vitest';

const shown = vi.hoisted(() => ({ list: [] as Array<{ title: string; body?: string; closed: boolean }>, sounds: [] as string[] }));
vi.mock('../../ui/toast', () => ({
  toast: (o: { title: string; body?: string }) => {
    const x = { title: o.title, body: o.body, closed: false };
    shown.list.push(x);
    return () => void (x.closed = true);
  },
}));
vi.mock('./sound', () => ({ playOnce: (id: string) => shown.sounds.push(id), stopSound: () => undefined }));

import type { AlertLogEntry } from '../../net/types';
import { announce } from './fired';
import './messages';

let n = 0;
const entry = (alertId: string, symbol: string, more: Partial<AlertLogEntry> = {}): AlertLogEntry =>
  ({ id: `e${++n}`, alertId, symbol, name: '', message: `${symbol.split(':')[1]} moves`, firedAt: 1_797_000_000, notify: { popup: true, sound: { id: 'bell' } }, ...more }) as unknown as AlertLogEntry;
const open = () => shown.list.filter((x) => !x.closed).map((x) => [x.title, x.body]);
const none = (): void => undefined;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('window', globalThis);
  shown.list = [];
  shown.sounds = [];
  return () => {
    vi.advanceTimersByTime(20_000);
    vi.useRealTimers();
    vi.unstubAllGlobals();
  };
});

it('makes one popup and one sound of many symbols at once', () => {
  announce(entry('list', 'US:SPY'), none);
  expect(open()).toEqual([['Alert: SPY', 'SPY moves']]);
  announce(entry('list', 'US:META', { message: 'look\nhere' }), none);
  announce(entry('list', 'US:AAPL'), none);
  vi.advanceTimersByTime(300);
  expect(open()).toEqual([['3 alerts', 'SPY moves\nMETA · look\nAAPL moves']]);
  for (let i = 0; i < 6; i++) announce(entry('list', `US:S${i}`), none);
  vi.advanceTimersByTime(300);
  expect(open()).toHaveLength(1);
  expect(open()[0][0]).toBe('9 alerts');
  expect(open()[0][1]).toMatch(/S2 moves\n… and 3 more$/);
  expect(shown.list).toHaveLength(3);
  expect(shown.sounds).toHaveLength(1);
});

it('says the name of the alert', () => {
  for (const s of ['US:SPY', 'US:META']) announce(entry('named', s, { name: 'Big shares' }), none);
  vi.advanceTimersByTime(300);
  expect(open()[0][0]).toBe('Big shares · 2 alerts');
});

it('leaves apart what is of another alert, of the same symbol, or later', () => {
  announce(entry('a', 'US:SPY'), none);
  announce(entry('b', 'US:META'), none);
  announce(entry('a', 'US:SPY'), none);
  vi.advanceTimersByTime(2000);
  announce(entry('b', 'US:AAPL'), none);
  vi.advanceTimersByTime(300);
  expect(open().map(([title]) => title)).toEqual(['Alert: SPY', 'Alert: META', 'Alert: SPY', 'Alert: AAPL']);
  expect(shown.sounds).toHaveLength(4);
});

it('goes on for ten seconds at most', () => {
  for (let i = 0; i < 12; i++) {
    announce(entry('long', `US:S${i}`), none);
    vi.advanceTimersByTime(1000);
  }
  expect(open().map(([title]) => title)).toEqual(['10 alerts', '2 alerts']);
});
