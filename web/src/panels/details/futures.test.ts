// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import type { CorporateEvent } from '../../chart/events/source';
import { futureOf, lastClose, moveOf, rolled } from './futures';

const at = (iso: string): number => Date.parse(iso) / 1000;
const closed = (iso: string): string | null => {
  const c = lastClose(at(iso));
  return c === null ? null : new Date(c * 1000).toISOString().slice(0, 16);
};

describe('the futures since the close', () => {
  it('stand in for the two indices, their funds and members', () => {
    expect(['TVC:SPX', 'US:VOO', 'TVC:IXIC', 'US:QQQ', 'TVC:DJI', 'BTCUSDT', 'US:XYZ'].map((s) => futureOf(s, null)?.symbol)).toEqual(['CME:ES', 'CME:ES', 'CME:NQ', 'CME:NQ', undefined, undefined, undefined]);
    expect([{ index: '500', ndx: true }, { index: '500' }, { index: '400' }, {}].map((m) => futureOf('US:ABC', m)?.symbol)).toEqual(['CME:NQ', 'CME:ES', undefined, undefined]);
    expect(futureOf('HKEX:00700', { ndx: true })).toBeNull();
  });

  it('count from the last regular close', () => {
    expect(closed('2026-12-22T15:00:00Z')).toBeNull(); // 10:00 in New York
    expect(closed('2026-12-22T21:00:00Z')).toBe('2026-12-22T21:00');
    expect(closed('2026-12-23T04:00:00Z')).toBe('2026-12-22T21:00'); // noon in Singapore
    expect(closed('2026-12-20T15:00:00Z')).toBe('2026-12-18T21:00'); // a Sunday
    expect(closed('2026-12-28T10:00:00Z')).toBe('2026-12-24T18:00'); // the 24th ended at 13:00, the 25th was a holiday
    expect(closed('2026-07-01T22:00:00Z')).toBe('2026-07-01T20:00'); // in summer
  });

  it('begin with the price at the close and need one after it', () => {
    const t = [100, 1000, 1900, 2800];
    expect(moveOf({ t, c: [1, 200, 205, 210] }, 1900, 10)).toEqual({ from: 200, to: 210, late: 10 });
    expect(moveOf({ t: [100, 1000], c: [1, 200] }, 1900)).toBeNull();
    expect(moveOf({ t: [100, 1900], c: [1, 200] }, 1900)).toBeNull();
    expect(moveOf({ t: [], c: [] }, 1900)).toBeNull();
  });

  it('are not shown across a change of the contract', () => {
    const roll = [{ kind: 'roll', date: '2026-12-14' }] as CorporateEvent[];
    const friday = at('2026-12-11T21:00:00Z');
    expect(rolled(roll, friday, at('2026-12-11T22:00:00Z'))).toBe(false);
    expect(rolled(roll, friday, at('2026-12-14T00:00:00Z'))).toBe(true); // Sunday 19:00: the session of the 14th
    expect(rolled(roll, at('2026-12-14T21:00:00Z'), at('2026-12-15T05:00:00Z'))).toBe(false);
    expect(rolled([{ kind: 'dividend', date: '2026-12-14' }] as CorporateEvent[], friday, at('2026-12-14T12:00:00Z'))).toBe(false);
  });
});
