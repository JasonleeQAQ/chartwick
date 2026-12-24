import { describe, expect, it } from 'vitest';
import { cdf, chanceOf, estimateOf, greeksOf, outcome, pastVol, planned, PLANS, position, stepOf, valueOf, volOf, type Leg, type Terms, type World } from './model';

const near = (a: number, b: number, by: number): void => expect(Math.abs(a - b)).toBeLessThan(by);

/** The same by summing up the outcomes themselves: no formula of the model is used. */
function bySum(kind: 'call' | 'put', strike: number, m: Terms): number {
  const n = 40_000;
  const width = m.vol * Math.sqrt(m.years);
  let sum = 0;
  for (let i = 0; i <= n; i++) {
    const z = -9 + (18 * i) / n;
    const s = m.spot * Math.exp((m.rate - m.paid) * m.years - (width * width) / 2 + width * z);
    const pay = Math.max(0, kind === 'call' ? s - strike : strike - s);
    sum += (i === 0 || i === n ? 0.5 : 1) * pay * Math.exp((-z * z) / 2);
  }
  return (Math.exp(-m.rate * m.years) * sum * (18 / n)) / Math.sqrt(2 * Math.PI);
}

const m: Terms = { spot: 100, years: 0.5, vol: 0.3, rate: 0.04, paid: 0.015 };

describe('the model', () => {
  it('has the normal distribution', () => {
    expect(cdf(0)).toBeCloseTo(0.5, 14);
    expect(cdf(1.96)).toBeCloseTo(0.975002104851780, 13);
    expect(cdf(-8) / 6.220960574271785e-16).toBeCloseTo(1, 7);
    expect(cdf(2.5) + cdf(-2.5)).toBeCloseTo(1, 14);
  });
  it('agrees with a book: Hull, S 42, K 40, 10 %, 20 %, half a year', () => {
    const h = { spot: 42, years: 0.5, vol: 0.2, rate: 0.1, paid: 0 };
    expect(valueOf('call', 40, h)).toBeCloseTo(4.76, 2);
    expect(valueOf('put', 40, h)).toBeCloseTo(0.81, 2);
  });
  it('agrees with the sum over all outcomes', () => {
    for (const kind of ['call', 'put'] as const) for (const strike of [60, 95, 100, 130]) near(valueOf(kind, strike, m), bySum(kind, strike, m), 1e-4);
  });
  it('has greeks that are the slopes of the value', () => {
    for (const kind of ['call', 'put'] as const) {
      const g = greeksOf(kind, 105, m);
      const v = (o: Partial<Terms>): number => valueOf(kind, 105, { ...m, ...o });
      near(g.delta, (v({ spot: 100.01 }) - v({ spot: 99.99 })) / 0.02, 1e-6);
      near(g.gamma, (v({ spot: 100.1 }) - 2 * v({}) + v({ spot: 99.9 })) / 0.01, 1e-5);
      near(g.vega, (v({ vol: 0.3001 }) - v({ vol: 0.2999 })) / 0.02, 1e-6);
      near(g.theta, (v({ years: 0.5 - 1e-5 }) - v({ years: 0.5 + 1e-5 })) / 2e-5 / 365, 1e-6);
      near(g.rho, (v({ rate: 0.0401 }) - v({ rate: 0.0399 })) / 0.02, 1e-6);
    }
  });
  it('has the greeks Deribit gives for BTC-26MAR27-48000-C', () => {
    const years = (Date.UTC(2027, 2, 26, 8) - 1798001481651) / (365 * 86_400_000);
    const t = { spot: 47630.51, years, vol: 0.6126, rate: 0, paid: 0 };
    const g = greeksOf('call', 48000, t);
    near(valueOf('call', 48000, t) / t.spot, 0.1196, 5e-5);
    near(g.delta, 0.55161, 2e-5);
    near(g.gamma, 2.684e-5, 1e-8);
    near(g.vega, 95.17909, 1e-3);
    near(g.theta, -31.3018, 3e-3);
    near(g.rho, 52.50454, 1e-3);
  });
  it('finds the volatility of a price, and says when there is none', () => {
    for (const strike of [80, 100, 140]) near(volOf('put', strike, valueOf('put', strike, m), m) ?? 0, 0.3, 1e-6);
    expect(volOf('call', 50, 40, m)).toBeNull();
    expect(volOf('call', 100, 200, m)).toBeNull();
    expect(volOf('call', 100, 5, { ...m, years: 0 })).toBeNull();
  });
  it('is worth what exercising brings at the end', () => {
    expect(valueOf('call', 90, { ...m, years: 0 })).toBe(10);
    expect(valueOf('put', 90, { ...m, years: 0 })).toBe(0);
    expect(greeksOf('put', 110, { ...m, years: 0 }).delta).toBe(-1);
  });
  it('takes the volatility of past closes', () => {
    const closes = Array.from({ length: 61 }, (_, i) => 100 * Math.exp(i % 2 ? 0.01 : 0));
    near(pastVol(closes, 60, 252) ?? 0, 0.01 * Math.sqrt((252 * 60) / 59), 1e-9);
    expect(pastVol([1, 2, 3], 60, 252)).toBeNull();
  });
});

describe('several legs', () => {
  const now = Date.UTC(2026, 11, 23);
  const w: World = { spot: 100, vol: 0.3, rate: 0.04, paid: 0, size: 100, now, endOf: (d) => Date.parse(`${d}T21:00:00Z`) };
  const leg = (kind: Leg['kind'], side: 1 | -1, strike: number, premium: number, count = 1, expiry = '2027-01-22'): Leg => ({ kind, side, strike, premium, count, expiry: kind === 'asset' ? '' : expiry, from: 'typed' });
  const of = (...legs: Leg[]) => {
    const p = position(legs, w);
    return { p, ...outcome(legs, p, w) };
  };

  it('a call: the premium is the most that is lost', () => {
    const r = of(leg('call', 1, 100, 4));
    expect(r.most).toBeNull();
    expect(r.least).toBeCloseTo(-400, 6);
    expect(r.even).toHaveLength(1);
    expect(r.even[0]).toBeCloseTo(104, 6);
    expect(r.p.cost).toBe(400);
  });
  it('a put sold short, a covered call, a condor', () => {
    const put = of(leg('put', -1, 95, 3));
    expect([put.most, put.least].map((x) => Math.round(x ?? NaN))).toEqual([300, -9200]);
    const covered = of(leg('asset', 1, 0, 100), leg('call', -1, 105, 2));
    expect([covered.most, covered.least].map((x) => Math.round(x ?? NaN))).toEqual([700, -9800]);
    expect(covered.even[0]).toBeCloseTo(98, 6);
    const condor = of(leg('put', 1, 90, 1), leg('put', -1, 95, 2), leg('call', -1, 105, 2), leg('call', 1, 110, 1));
    expect([condor.most, condor.least].map((x) => Math.round(x ?? NaN))).toEqual([200, -300]);
    expect(condor.even.map((x) => Math.round(x * 1000) / 1000)).toEqual([93, 107]);
  });
  it('a call sold short loses without limit, and breaks even far away', () => {
    const r = of(leg('call', -1, 100, 500));
    expect(r.least).toBeNull();
    expect(r.even[0]).toBeCloseTo(600, 4);
  });
  it('nothing is won or lost at the start, whatever premium was typed', () => {
    const { p } = of(leg('call', 1, 100, 6), leg('put', 1, 100, 2.5));
    near(p.at(100, now), 0, 1e-3);
  });
  it('a calendar ends with the nearer leg, the later one keeps a value', () => {
    const legs = planned('calendar', 100, '2027-01-22', '2027-02-19').map((l) => ({ ...l, premium: estimateOf(l, w) }));
    const p = position(legs, w);
    const r = outcome(legs, p, w);
    expect(p.end).toBe(w.endOf('2027-01-22'));
    expect(r.even).toHaveLength(2);
    expect(r.most ?? 0).toBeGreaterThan(0);
    near(r.least ?? 0, -p.cost, 1);
  });
  it('the chance of a gain is the share of outcomes that win', () => {
    const plans: Leg[][] = [
      [leg('call', 1, 100, 4)],
      [leg('put', -1, 95, 3)],
      [leg('put', 1, 90, 1), leg('put', -1, 95, 2), leg('call', -1, 105, 2), leg('call', 1, 110, 1)],
      [leg('call', 1, 100, 6), leg('put', 1, 100, 2.5)],
      [leg('call', 1, 100, 0.5), leg('call', -1, 110, 0.5)],
      planned('calendar', 100, '2027-01-22', '2027-02-19').map((l) => ({ ...l, premium: estimateOf(l, w) })),
    ];
    for (const legs of plans) {
      const p = position(legs, w);
      const years = (p.end - w.now) / (365 * 86_400_000);
      // Slices of equal width of the normal distribution, one after the other.
      let [won, all] = [0, 0];
      for (let z = -8; z < 8; z += 1e-4) {
        const share = Math.exp((-z * z) / 2);
        all += share;
        if (p.at(w.spot * Math.exp((w.rate - w.vol ** 2 / 2) * years + w.vol * Math.sqrt(years) * z), p.end) > 1e-6) won += share;
      }
      near(chanceOf(p, outcome(legs, p, w), w) ?? NaN, won / all, 2e-4);
    }
    const only = [leg('asset', 1, 0, 100)];
    const p = position(only, w);
    expect(chanceOf(p, outcome(only, p, w), w)).toBeNull();
  });
  it('makes every plan with round or with traded strikes', () => {
    expect([100, 6800, 272, 0.4].map(stepOf)).toEqual([2, 200, 10, 0.01]);
    for (const id of PLANS) {
      const legs = planned(id, 6812, '2027-01-22', '2027-02-19');
      expect(legs.length).toBeGreaterThan(0);
      for (const l of legs) expect(l.kind === 'asset' || l.strike % stepOf(6812) === 0).toBe(true);
    }
    const traded = planned('strangle', 100, 'a', 'b', () => [80, 96, 104, 120]);
    expect(traded.map((l) => l.strike)).toEqual([96, 104]);
  });
});
