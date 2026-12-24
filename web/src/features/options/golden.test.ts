import { expect, it } from 'vitest';
import golden from './golden.json';
import { greeksOf, position, valueOf, type Leg } from './model';

/** Made by scripts/figures/options.py, which shares nothing with the model. */
it.each(golden.map((g) => [`${g.kind} ${g.strike} at ${g.spot}, ${g.days.toFixed(2)} days, ${g.vol}, ${g.rate}`, g] as const))('%s', (_name, g) => {
  const kind = g.kind as 'call' | 'put';
  const m = { spot: g.spot, years: g.days / 365, vol: g.vol, rate: g.rate, paid: g.paid };
  expect(Math.abs(valueOf(kind, g.strike, m) - g.value)).toBeLessThan(1e-10 * g.spot);
  const got = greeksOf(kind, g.strike, m);
  for (const k of ['delta', 'gamma', 'vega', 'theta', 'rho'] as const) expect(Math.abs(got[k] - g[k]), k).toBeLessThan(1e-9 * Math.max(1, Math.abs(g[k])));
});

it('a sold leg with a typed premium wins and loses what the figures say, days before the end and at it', () => {
  const at = (days: number) => golden.find((g) => g.kind === 'put' && g.spot === 500 && g.strike === 510 && g.rate > 0 && g.days === days) as (typeof golden)[number];
  const end = Date.UTC(2027, 0, 15, 21);
  const premium = at(30).value;
  const legs: Leg[] = [{ kind: 'put', side: -1, count: 2, strike: 510, expiry: 'x', premium, from: 'typed' }];
  const p = position(legs, { spot: 500, vol: 0.24, rate: 0.0412, paid: 0, size: 100, now: end - 30 * 86_400_000, endOf: () => end });
  for (const days of [30, 7, 1, 0]) expect(p.at(500, end - days * 86_400_000)).toBeCloseTo(-200 * (at(days).value - premium), 4);
});
