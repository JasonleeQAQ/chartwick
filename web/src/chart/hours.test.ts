import { describe, expect, it, vi } from 'vitest';
import type { SymbolInfo } from '../net/types';
import { barEnd, marketText } from './market-time';
import './messages';
import { Openings } from './openings';
import { clockOf } from './sessions';

type Is = { state: string; closes: string | null; bars?: number };
interface Table {
  first: string;
  infos: Record<string, SymbolInfo>;
  moments: Array<{ at: string; what: string; is: Record<string, Is> }>;
}
// Not a plain import: the Docker build checks the types of web/ alone, where this file is not there.
const files = import.meta.glob('../../../server/internal/alerts/testdata/hours.json', { eager: true, import: 'default' });
const table = Object.values(files)[0] as Table;
const infos = table.infos;
const utc = (s: string): number => Date.parse(s) / 1000;

/** The server's alerts are tested with the same file (hours_test.go), so that both know the same. */
describe('hours around holidays', () => {
  it.each(Object.keys(infos))('%s', (symbol) => {
    const info = infos[symbol];
    const clock = clockOf(info);
    const openings = Openings.of(info, '15m', undefined, utc(table.first));
    const wrong: string[] = [];
    for (const m of table.moments) {
      const want = m.is[symbol];
      const at = utc(m.at);
      const state = clock.state(at);
      const end = state === 'regular' ? barEnd(clock, at, '1D') : null;
      const bars = openings?.from(utc(table.first), at);
      if (state !== want.state) wrong.push(`${m.at} ${m.what}: ${state}, not ${want.state}`);
      if (end !== (want.closes === null ? null : utc(want.closes))) wrong.push(`${m.at} ${m.what}: closes ${end && new Date(end * 1000).toISOString()}, not ${want.closes}`);
      if (want.bars !== undefined && Math.floor(bars ?? NaN) !== want.bars) wrong.push(`${m.at} ${m.what}: ${bars} bars, not ${want.bars}`);
    }
    expect(wrong).toEqual([]);
  });

  it('counts down to the end of a short day, and to none that is not known', () => {
    const [spx, vix, nq] = ['TVC:SPX', 'CBOE:VIX', 'CME:NQ'].map((s) => clockOf(infos[s]));
    expect(barEnd(spx, utc('2026-12-24T17:30Z'), '1h')).toBe(utc('2026-12-24T18:00Z'));
    expect(barEnd(vix, utc('2026-12-24T18:00Z'), '1h')).toBe(utc('2026-12-24T18:15Z'));
    expect(barEnd(nq, utc('2026-12-24T17:55Z'), '5m', 'eth')).toBe(utc('2026-12-24T18:00Z'));
    expect(barEnd(nq, utc('2026-12-24T18:00Z'), '5m', 'eth')).toBeNull();
    expect(barEnd(nq, utc('2026-12-24T17:00Z'), '4h', 'eth')).toBeNull();
    expect(barEnd(spx, utc('2026-12-21T14:30Z'), '1W')).toBe(utc('2026-12-24T18:00Z'));
    expect(barEnd(nq, utc('2026-12-21T05:00Z'), '1W', 'eth')).toBeNull();
  });

  it('is told in words', () => {
    vi.useFakeTimers();
    const says = (symbol: string, at: string): string => (vi.setSystemTime(utc(at) * 1000), marketText(clockOf(infos[symbol])));
    expect(says('TVC:SPX', '2026-12-24T17:59Z')).toBe('Market open, closes in 01:00');
    expect(says('TVC:SPX', '2026-12-24T18:01Z')).toBe('Market closed, opens in 3d 20h');
    expect(says('CME:NQ', '2026-12-24T17:59Z')).toBe('Market open, holiday hours, closes early');
    expect(says('CME:NQ', '2026-12-24T18:01Z')).toBe('Holiday hours, may be closed already');
    expect(says('CME:NQ', '2026-12-24T19:01Z')).toBe('Market closed, opens in 3d 19h');
    vi.useRealTimers();
  });
});
