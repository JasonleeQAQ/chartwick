// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({
  listAlerts: vi.fn(async () => ({ alerts: [] as unknown[], email: false, silent: false })),
  getAlertsLog: vi.fn(async () => ({ entries: [] as unknown[], total: 0 })),
  getQuiet: vi.fn(async (): Promise<unknown> => ({ on: true, loud: [], quiet: true, now: 0 })),
}));
vi.mock('../../net/api', async (real) => ({ ...(await real<object>()), ...api }));

import { prefs } from '../../core/store';
import { quotes, socket } from '../../net/market';
import type { AlertLogEntry, QuoteItem } from '../../net/types';
import { clearToasts } from '../../ui/toast';
import './messages';
import { alertPrefs } from './prefs';
import { alerts } from './service';
import { grouped, summaryLine } from './summary';

const NOW = new Date(2026, 11, 24, 8, 0).getTime();
const at = (hour: number, minute = 0): number => new Date(2026, 11, 24, hour, minute).getTime() / 1000;
let n = 0;
const entry = (more: Partial<AlertLogEntry> = {}): AlertLogEntry =>
  ({ id: `e${++n}`, alertId: 'a', symbol: 'US:SPY', name: '', type: 'price', message: 'SPY crossing down 480', price: 480, level: 480, firedAt: at(4), quiet: true, notify: { popup: false }, ...more }) as AlertLogEntry;

const texts = (): string[] => [...document.querySelectorAll<HTMLElement>('.toast')].map((x) => `${x.querySelector('strong')?.textContent}\n${x.querySelector('.toast-body')?.textContent}`);
let begin: () => void;
let hidden = false;
const see = (visible: boolean): void => {
  hidden = !visible;
  document.dispatchEvent(new Event('visibilitychange'));
};
const logged = (...list: AlertLogEntry[]): void => void api.getAlertsLog.mockResolvedValue({ entries: list, total: list.length });
/** The server's clock, which may be another than that of the device */
const quiet = (now: boolean, ahead = 0): void => void api.getQuiet.mockImplementation(async () => ({ on: true, loud: [], quiet: now, now: Math.floor(Date.now() / 1000) + ahead }));
const soon = async (ms = 500): Promise<void> => {
  await vi.advanceTimersByTimeAsync(ms);
  await vi.dynamicImportSettled();
  await vi.advanceTimersByTimeAsync(1);
};

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => (hidden ? 'hidden' : 'visible'));
  hidden = false;
  prefs.set('alertsSeen', at(1));
  prefs.set('alertsTold', 0);
  quotes.receive([{ symbol: 'US:SPY', last: 484.8, open: 480, chg: 0.01 } as QuoteItem]);
  quiet(true);
  logged();
  let stop = (): void => undefined;
  begin = () => (stop = alerts.start());
  return () => {
    stop();
    clearToasts();
    vi.restoreAllMocks();
    vi.useRealTimers();
  };
});

it('says what fired, when, at what price and where the price is', () => {
  const now = NOW / 1000;
  expect(summaryLine([entry({ firedAt: at(4, 41) })], 484.8, now)).toBe('SPY · crossing down 480 · 04:41 at 480.00 · now 484.80 (+1.00%)');
  expect(summaryLine([entry(), entry({ firedAt: at(3) })], undefined, now)).toBe('SPY · crossing down 480 · 2 times, last 04:00 at 480.00');
  expect(summaryLine([entry({ name: 'Floor', price: 0 })], 484.8, now)).toBe('SPY · Floor · 04:00');
  expect(grouped([entry({ firedAt: at(2) }), entry({ alertId: 'b' }), entry({ firedAt: at(5) })]).map((g) => g.length)).toEqual([2, 1]);
});

it('sums up once when the page is opened, without what was loud or read', async () => {
  logged(entry(), entry({ alertId: 'b', quiet: false }), entry({ alertId: 'c', firedAt: at(0) }), entry({ alertId: 'd', problem: { code: 'x', message: 'x' } }));
  begin();
  await soon();
  expect(texts()).toEqual(['Fired in the quiet time: 1\nSPY · crossing down 480 · 04:00 at 480.00 · now 484.80 (+1.00%)']);
  await soon(3_600_000);
  expect(texts()).toHaveLength(1);
  document.querySelector<HTMLElement>('.toast .icon-btn')?.click();
  expect(texts()).toEqual([]);
  expect(alertPrefs.told()).toBe(at(4));
  expect(alertPrefs.seen()).toBe(at(1)); // the count of unread ones stays
  see(false);
  await soon(3_600_000);
  see(true);
  await soon();
  expect(texts()).toEqual([]);
});

it('goes by the clock of the server where that of the device is wrong', async () => {
  quiet(true, -7 * 86_400);
  prefs.set('alertsSeen', at(1) - 7 * 86_400);
  logged(entry({ firedAt: at(4) - 7 * 86_400 }));
  begin();
  await soon();
  expect(texts()).toEqual(['Fired in the quiet time: 1\nSPY · crossing down 480 · 04:00 at 480.00 · now 484.80 (+1.00%)']);
});

it('goes away when it was read on another device or in the log', async () => {
  logged(entry());
  begin();
  await soon();
  expect(texts()).toHaveLength(1);
  alerts.markSeen(at(4)); // one of them was opened
  expect(texts()).toHaveLength(1);
  alerts.markSeen();
  expect(texts()).toEqual([]);
});

it('waits for the end of the quiet time, and for somebody who looks', async () => {
  begin();
  await soon();
  logged(entry());
  socket.events.emit('alertsChanged', undefined);
  await soon();
  expect(texts()).toEqual([]); // still quiet, and the page was open all the time
  see(false);
  quiet(false);
  socket.events.emit('alertsChanged', undefined);
  await soon();
  expect(texts()).toEqual([]);
  see(true);
  await soon();
  expect(texts()).toHaveLength(1);
});
