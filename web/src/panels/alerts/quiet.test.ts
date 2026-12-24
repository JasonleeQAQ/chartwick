import { describe, expect, it } from 'vitest';
import type { AlertQuietNow } from '../../net/types';
import { loudChoices, nearTime, nextClock, NEW_YORK, QUIET, quietState, spanIn } from './quiet';

const SG = 'Asia/Singapore';
const at = (iso: string): number => Date.parse(iso) / 1000;
const state = (p: Partial<AlertQuietNow>): AlertQuietNow => ({ ...QUIET, on: true, now: 0, quiet: true, ...p });

describe('quiet times in words', () => {
  // Wednesday, 14:00 in Singapore
  const now = at('2026-12-16T06:00:00Z');

  it('names the time shortly', () => {
    expect(nearTime(at('2026-12-16T14:30:00Z'), now, SG)).toBe('22:30');
    expect(nearTime(at('2026-12-17T14:30:00Z'), now, SG)).toBe('Thu 22:30');
    expect(nearTime(at('2026-12-28T14:30:00Z'), now, SG)).toBe('Mon 2026-12-28 22:30');
  });

  it('says until when', () => {
    expect(quietState(null, now)).toBeNull();
    expect(quietState(state({ on: false, quiet: false }), now)).toBeNull();
    expect(quietState(state({ until: at('2026-12-16T14:30:00Z') }), now, SG)).toMatchObject({ label: 'alert.quiet.now', vars: { time: '22:30' }, quiet: true });
    expect(quietState(state({}), now, SG)).toMatchObject({ label: 'alert.quiet.always' });
    const until = now + 3600;
    expect(quietState(state({ quiet: false, until, loudUntil: until }), now, SG)).toMatchObject({ label: 'alert.quiet.excepted', excepted: true });
    // An exception that is over counts no more.
    expect(quietState(state({ quiet: false, until, loudUntil: now - 1 }), now, SG)).toMatchObject({ label: 'alert.quiet.nextQuiet', excepted: false });
  });

  it('finds the close of New York across the change of the clocks', () => {
    const weekday = (d: number): boolean => d > 0 && d < 6;
    expect(nextClock(now, '16:00', NEW_YORK, weekday)).toBe(at('2026-12-16T21:00:00Z'));
    expect(nextClock(at('2027-03-12T22:00:00Z'), '16:00', NEW_YORK, weekday)).toBe(at('2027-03-15T20:00:00Z'));
    expect(nextClock(at('2026-12-16T00:00:00Z'), '08:00', SG)).toBe(at('2026-12-17T00:00:00Z'));
  });

  it('offers what lasts longer than it is loud anyway', () => {
    const labels = (q: AlertQuietNow, t: number): string[] => loudChoices(q, t, SG).map((x) => x.label.replace('alert.quiet.', ''));
    expect(labels(state({ until: at('2026-12-16T14:30:00Z') }), now)).toEqual(['hour', 'hours', 'next', 'close', 'morning']);
    // 23:00 in Singapore: loud until New York closes at 05:00
    const night = at('2026-12-16T15:00:00Z');
    expect(labels(state({ quiet: false, until: at('2026-12-16T21:00:00Z') }), night)).toEqual(['morning']);
  });

  it('turns the hours of New York into those of here, summer and winter', () => {
    const [us] = QUIET.loud;
    expect(spanIn(us, at('2026-12-16T00:00:00Z'), SG)).toEqual({ from: '22:30', to: '05:00', days: 0 });
    expect(spanIn(us, at('2026-07-01T00:00:00Z'), SG)).toEqual({ from: '21:30', to: '04:00', days: 0 });
    expect(spanIn({ ...us, from: '18:00' }, at('2026-07-01T00:00:00Z'), SG)).toMatchObject({ from: '06:00', days: 1 });
    expect(spanIn({ ...us, zone: SG, from: '08:00', to: '23:00' }, at('2026-12-16T00:00:00Z'), NEW_YORK)).toMatchObject({ from: '19:00', days: -1 });
  });
});
