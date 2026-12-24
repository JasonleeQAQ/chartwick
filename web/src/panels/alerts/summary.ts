import { formatPct, formatPrice } from '../../core/format';
import { t } from '../../core/i18n';
import { formatLocal } from '../../core/time';
import { quotes } from '../../net/market';
import type { AlertLogEntry } from '../../net/types';
import { toast } from '../../ui/toast';
import { subjectOf } from './event';
import { alertPrefs } from './prefs';
import { nearTime } from './quiet';
import './summary-messages';

const LINES = 6;
const LONGEST = 60;
const WEEK = 6 * 86_400;
/** How long prices are waited for, in ms: it goes without those that have not come */
const PATIENCE = 2500;

/** The times one alert fired for one symbol, the newest first. */
export function grouped(list: readonly AlertLogEntry[]): AlertLogEntry[][] {
  const by = new Map<string, AlertLogEntry[]>();
  for (const e of [...list].sort((a, b) => b.firedAt - a.firedAt)) {
    const key = `${e.alertId}/${e.symbol}`;
    const of = by.get(key);
    if (of) of.push(e);
    else by.set(key, [e]);
  }
  return [...by.values()];
}

/** "SPY · crossing down 480 · 22:41 at 479.90 · now 483.50 (+0.75%)" */
export function summaryLine(of: readonly AlertLogEntry[], price: number | undefined, now: number): string {
  const [e] = of;
  const code = subjectOf(e);
  let what = e.name || e.message.split('\n')[0].trim();
  if (what.startsWith(`${code} `)) what = what.slice(code.length + 1);
  if (what.length > LONGEST) what = `${what.slice(0, LONGEST - 1)}…`;
  const time = now - e.firedAt < WEEK ? nearTime(e.firedAt, now) : formatLocal(e.firedAt);
  const vars = { n: of.length, time, price: formatPrice(e.price) };
  const priced = e.price > 0;
  const when = of.length > 1 ? t(priced ? 'alert.summary.times' : 'alert.summary.times.plain', vars) : priced ? t('alert.summary.at', vars) : time;
  const parts = [code, what, when];
  if (priced && price !== undefined && price > 0) parts.push(t('alert.summary.now', { price: formatPrice(price), change: formatPct(price / e.price - 1) }));
  return parts.filter(Boolean).join(' · ');
}

/** Gives what is known of the prices once all have come, or after a while. */
function pricesOf(symbols: readonly string[]): Promise<void> {
  return new Promise((done) => {
    const missing = new Set(symbols);
    if (missing.size === 0) return done();
    let off: (() => void) | null = null;
    let over = false;
    const end = (): void => {
      over = true;
      window.clearTimeout(timer);
      off?.();
      done();
    };
    const timer = window.setTimeout(end, PATIENCE);
    off = quotes.subscribe(symbols, (items) => {
      for (const q of items) missing.delete(q.symbol);
      if (missing.size === 0 && !over) end();
    });
    if (over) off();
  });
}

let close: (() => void) | null = null;
let unwatch: (() => void) | null = null;
let turn = 0;

/** One notice of what fired unheard, until it is closed here or on another device. */
export async function showSummary(list: readonly AlertLogEntry[], clock: () => number): Promise<void> {
  const mine = ++turn;
  const groups = grouped(list);
  const shown = groups.slice(0, LINES);
  const symbols = [...new Set(shown.filter(([e]) => e.price > 0 && e.symbol).map(([e]) => e.symbol))];
  await pricesOf(symbols);
  const until = Math.max(...list.map((e) => e.firedAt));
  if (mine !== turn || alertPrefs.told() >= until) return;
  const now = clock();
  const lines = shown.map((of) => summaryLine(of, quotes.get(of[0].symbol)?.last, now));
  if (groups.length > LINES) lines.push(t('alert.fired.more', { n: groups.length - LINES }));
  const read = (): void => {
    close = null;
    unwatch?.();
    unwatch = null;
    if (alertPrefs.told() < until) alertPrefs.setTold(until);
  };
  close?.();
  unwatch?.();
  close = toast({
    title: t('alert.summary', { n: list.length }),
    body: lines.join('\n'),
    note: symbols.some((s) => quotes.get(s)) ? t('alert.summary.asOf', { time: nearTime(now, now) }) : undefined,
    kind: 'info',
    timeout: 0,
    keep: false,
    onClose: read,
    actions: [
      {
        label: t('alert.summary.open'),
        run: () => {
          read();
          void import('../../features/push/open').then((m) => m.openAlert('log'));
        },
      },
    ],
  });
  unwatch = alertPrefs.onTold(() => {
    if (alertPrefs.told() < until) return;
    const end = close;
    read();
    end?.();
  });
}
