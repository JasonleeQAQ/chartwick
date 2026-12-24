import { describe, expect, it } from 'vitest';
import type { Session } from '../../net/types';
import type { Values } from '../../ui/options';
import type { ChartController } from '../controller';
import { countUntil } from '../data';
import { profileInputs } from './alert-spec';
import type { ProfileBar } from './engine';
import { periodConfig, periodDefaults, rowsFrom, tpoDefaults, volumeDefaults } from './options';
import { PeriodProfiles } from './periods';
import { calendarOf } from './sessions';
import type { BarSource } from './source';

/**
 * The server works out the same levels for alerts. This makes the examples it is tested with
 * (server/internal/profile/levels_test.go) from what the chart draws; `npx vitest run -u levels` writes them anew.
 */
const FILE = '../../../../server/internal/profile/testdata/levels.json';

const STEP = 900;
const at = (iso: string): number => Date.parse(iso) / 1000;

interface Market {
  kind: string;
  timezone: string;
  sessions: Session[];
  /** Does it trade at a time of its own day? minutes, and the day of the week */
  open(minute: number, weekday: number): boolean;
}
const MARKETS: Record<string, Market> = {
  crypto: { kind: 'crypto', timezone: 'UTC', sessions: [], open: () => true },
  stock: { kind: 'stock', timezone: 'America/New_York', sessions: ['rth', 'eth'], open: (m, d) => d > 0 && d < 6 && m >= 240 && m < 1200 },
  future: { kind: 'future', timezone: 'America/Chicago', sessions: [], open: (m, d) => (d === 0 ? m >= 1020 : d === 5 ? m < 960 : d < 5 && (m < 960 || m >= 1020)) },
};

/** Two weeks around the end of summer time in New York: a random walk, the same every time. */
function walk(m: Market, seed: number): ProfileBar[] {
  let s = seed;
  const rnd = (): number => (s = (s * 16807) % 2147483647) / 2147483647;
  const cents = (v: number): number => Math.round(v * 100) / 100;
  const clock = new Intl.DateTimeFormat('en-US', { timeZone: m.timezone, weekday: 'short', hour: 'numeric', minute: 'numeric', hourCycle: 'h23' });
  const out: ProfileBar[] = [];
  let price = 100;
  for (let time = at('2026-10-26T00:00:00Z'); time < at('2026-11-06T17:00:00Z'); time += STEP) {
    const p = Object.fromEntries(clock.formatToParts(time * 1000).map((x) => [x.type, x.value]));
    if (!m.open(Number(p.hour) * 60 + Number(p.minute), ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(p.weekday))) continue;
    const open = price;
    const close = cents(open + (rnd() - 0.5) * 1.6);
    price = close;
    out.push({ time, open, high: cents(Math.max(open, close) + rnd() * 0.4), low: cents(Math.min(open, close) - rnd() * 0.4), close, volume: Math.round(rnd() * 1000) });
  }
  return out;
}

const sessions = (...on: number[]) =>
  [
    { name: 'Asia', start: '09:00', end: '15:30', zone: 'Asia/Tokyo' },
    { name: 'London', start: '08:00', end: '16:30', zone: 'Europe/London' },
    { name: 'New York', start: '09:30', end: '16:00', zone: 'America/New_York' },
    { name: 'Night', start: '22:00', end: '02:00', zone: 'exchange' },
  ].map((s, i) => ({ ...s, on: on.includes(i) }));

interface Case {
  name: string;
  market: string;
  kind: 'tpo' | 'volume';
  values: Values;
  /** Which session's profile */
  part?: number;
  /** The last bar opens before this time */
  until?: string;
}
const CASES: Case[] = [
  { name: 'volume of the day', market: 'crypto', kind: 'volume', values: {} },
  { name: 'volume of the week in ticks', market: 'crypto', kind: 'volume', values: { period: 'week', rowLayout: 'ticks', ticks: 25 } },
  { name: 'volume of two days', market: 'stock', kind: 'volume', values: { period: 'day', every: 2, valueArea: 68 } },
  { name: 'volume before the bell', market: 'stock', kind: 'volume', values: { hours: 'pre' } },
  { name: 'volume of the month', market: 'future', kind: 'volume', values: { period: 'month', rows: 60 } },
  { name: 'market profile of the day', market: 'crypto', kind: 'tpo', values: {} },
  { name: 'market profile of a trading day of a future', market: 'future', kind: 'tpo', values: { block: 60 } },
  { name: 'market profile of the week', market: 'future', kind: 'tpo', values: { period: 'week' } },
  { name: 'market profile over midnight', market: 'crypto', kind: 'tpo', values: { hours: 'custom', start: '20:00', end: '04:00' } },
  { name: 'market profile of regular hours', market: 'stock', kind: 'tpo', values: { hours: 'regular', rowLayout: 'ticks', ticks: 10 } },
  { name: 'London', market: 'crypto', kind: 'tpo', values: { parts: 'apart', sessions: sessions(0, 1, 2) }, part: 1 },
  { name: 'New York while it runs', market: 'crypto', kind: 'tpo', values: { parts: 'apart', sessions: sessions(0, 1, 2) }, part: 2 },
  { name: 'three sessions in one', market: 'crypto', kind: 'tpo', values: { parts: 'together', sessions: sessions(0, 1, 2) } },
  { name: 'a session over midnight', market: 'crypto', kind: 'tpo', values: { parts: 'apart', sessions: sessions(1, 3) }, part: 3, until: '2026-11-06T01:00:00Z' },
  { name: 'sessions of a future', market: 'future', kind: 'tpo', values: { parts: 'together', sessions: sessions(1, 2), rowLayout: 'rows', rows: 40 } },
];

const bars = Object.fromEntries(Object.entries(MARKETS).map(([k, m], i) => [k, walk(m, 11 + i)]));

/** A chart of one symbol, as far as profiles look at it. */
function chart(m: Market, list: ProfileBar[]) {
  const shown = list.map((b) => ({ ...b, srcFrom: b.time, srcTo: b.time }));
  const c = {
    tf: '15m',
    info: { kind: m.kind, timezone: m.timezone, sessions: m.sessions },
    session: m.sessions.length > 0 ? 'eth' : undefined,
    zone: () => 'UTC',
    tick: () => 0.01,
    visibleBars: () => ({ from: 0, to: shown.length - 1 }),
    data: { bars: shown, last: shown.at(-1), indexAt: (t: number) => countUntil(list, t) - 1, indexOfSource: () => undefined },
  } as unknown as ChartController;
  const source = {
    get: (from: number, to: number) => ({ bars: list.filter((b) => b.time >= from && b.time < to), tf: '15m', loading: false }),
  } as unknown as BarSource;
  return { c, profiles: new PeriodProfiles(c, source) };
}

function run(x: Case) {
  const m = MARKETS[x.market];
  const list = bars[x.market].filter((b) => !x.until || b.time < at(x.until));
  const { c, profiles } = chart(m, list);
  const values: Values = { ...(x.kind === 'tpo' ? tpoDefaults : { ...volumeDefaults, ...periodDefaults }), period: 'day', ...x.values };
  const o = periodConfig(x.kind, values, rowsFrom(values, 0.01), calendarOf(c.info).zone);
  const items = profiles.update(o, JSON.stringify(values)).items.filter((i) => x.part === undefined || i.session?.index === x.part);
  return items.slice(-3).flatMap((item) => {
    const inputs = profileInputs(c, profiles, o, values, '15m', item);
    const p = item.volume ?? item.tpo;
    if (!inputs || !p) return [];
    const { tpo } = item;
    return [
      {
        name: x.name,
        market: x.market,
        count: list.length,
        inputs,
        levels: {
          poc: p.poc,
          vah: p.vah,
          val: p.val,
          poorHigh: tpo?.poorHigh ? tpo.top : null,
          poorLow: tpo?.poorLow ? tpo.bottom : null,
          singles: tpo?.singles.map((z) => [z.low, z.high]) ?? [],
          from: p.from,
        },
      },
    ];
  });
}

describe('levels for alerts', () => {
  const found = CASES.map(run);

  it('are of the running period and of the one before', () => {
    for (const [i, list] of found.entries()) expect(list.map((f) => f.inputs.back), CASES[i].name).toEqual([1, 0]);
  });

  it('are the ones the server is tested with', async () => {
    const lines = (l: unknown[]): string => `[\n${l.map((v) => JSON.stringify(v)).join(',\n')}\n]`;
    const markets = Object.entries(MARKETS).map(([k, m]) => {
      const rows = bars[k].map((b) => [b.time, b.open, b.high, b.low, b.close, b.volume]);
      return `${JSON.stringify(k)}: {"kind": "${m.kind}", "timezone": "${m.timezone}", "bars": ${lines(rows)}}`;
    });
    await expect(`{"markets": {\n${markets.join(',\n')}\n},\n"cases": ${lines(found.flat())}}\n`).toMatchFileSnapshot(FILE);
  });
});
