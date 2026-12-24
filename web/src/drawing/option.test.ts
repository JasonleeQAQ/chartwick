import { describe, expect, it } from 'vitest';
import { PLANS } from '../features/options/model';
import { readLook } from '../features/options/state';
import type { SymbolInfo } from '../net/types';
import type { Values } from '../ui/options';
import type { GeoCtx } from './context';
import { moveBy } from './edit';
import { DAY, mockBars, mockCtx } from './mock-context';
import type { Drawing } from './model';
import { styleOf, tool, toolsReady } from './registry';
import type { TextShape } from './shapes';
import './tools';
import { coneOf, pastCones } from './tools/expected-move';
import { addLeg, dataOf, gridOf, madeOf, planLegs, planOf, removeLeg, strikeNear, strikeStep } from './tools/option-model';
import { draftOf, drawnOf } from './tools/option-handover';
import { STARTS } from './tools/option-light';
import { marketOf } from './trading-days';
import { realised } from './volatility';

const before = tool('option');
if (before?.handles) throw new Error('the code of the option is there before it is asked for');
await toolsReady(['option']);

const info: SymbolInfo = { symbol: 'X', kind: 'stock', timezone: 'America/New_York', hours: { regular: [['09:30', '16:00']], extended: [], weekend: false, allDay: false } };
/** Daily bars at the open of the days that trade, and after them one step for each calendar day, as the chart has it */
function stockCtx(n = 300, over: Partial<GeoCtx> = {}): GeoCtx {
  const { days } = marketOf(info);
  let seed = 7;
  const chance = (): number => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const times: number[] = [];
  for (let t = Date.parse('2025-06-02T14:30Z') / 1000; times.length < n; t += DAY) if (days.isOpen(days.dayAt(t))) times.push(t);
  let close = 500;
  const bars = times.map((time) => {
    const open = close;
    close *= Math.exp((chance() + chance() + chance() - 1.5) * 0.02);
    return { time, open, high: Math.max(open, close) * 1.002, low: Math.min(open, close) * 0.998, close, volume: 1 };
  });
  const last = times[n - 1];
  const index = (t: number): number => (t >= last ? n - 1 + Math.floor((t - last) / DAY + 0.02) : Math.max(0, times.filter((x) => x <= t).length - 1));
  const timeAt = (i: number): number => times[i] ?? last + (i - n + 1) * DAY;
  const x = (t: number): number => (index(t) - n + 60) * 10;
  return mockCtx({
    bars,
    market: marketOf(info),
    index,
    timeAt,
    x,
    xf: (t) => (t >= last ? x(last) + ((t - last) / DAY) * 10 : x(t)),
    t: (px) => timeAt(Math.round(px / 10) + n - 60),
    tf: (px) => (px / 10 >= 59 ? last + (px / 10 - 59) * DAY : timeAt(Math.round(px / 10) + n - 60)),
    y: (p) => 500 - (p - 300) * 1.25,
    p: (y) => 300 + (500 - y) / 1.25,
    ...over,
  });
}
const ctx = stockCtx();
const LAST = ctx.bars.length - 1;
function draw(id: string, bar = LAST, over: Partial<Drawing> = {}, c = ctx): Drawing {
  const def = tool(id);
  if (!def?.complete) throw new Error(id);
  const d: Drawing = { id: 'x', tool: id, pane: 'main', points: def.complete([{ t: c.timeAt(bar), p: c.bars[bar].close }], c), style: {}, z: 0, createdAt: 0, ...over };
  return { ...d, data: over.data ?? def.capture?.(d, c) };
}
const words = (d: Drawing, c = ctx): string =>
  (tool(d.tool)?.geometry(d, c) ?? []).filter((s): s is TextShape => s.k === 'text').map((s) => s.text).join('\n');

/** Cox, Ross and Rubinstein's tree of a European option: nothing in it is shared with the formula. */
function tree(call: boolean, spot: number, strike: number, years: number, vol: number, rate: number, steps = 4000): number {
  const dt = years / steps;
  const u = Math.exp(vol * Math.sqrt(dt));
  const q = (Math.exp(rate * dt) - 1 / u) / (u - 1 / u);
  const off = Math.exp(-rate * dt);
  let v = Array.from({ length: steps + 1 }, (_, i) => Math.max(0, (call ? 1 : -1) * (spot * u ** (2 * i - steps) - strike)));
  for (let n = steps; n > 0; n--) v = v.slice(0, n).map((x, i) => off * (q * v[i + 1] + (1 - q) * x));
  return v[0];
}

describe('the option', () => {
  it('has the prices of a binomial tree', () => {
    for (const [kind, strike] of [['call', 520], ['put', 470], ['call', 500]] as const) {
      const d = draw('option', LAST, { data: { legs: [{ kind, side: 1, count: 1 }], vol: 24 }, style: { rate: 4 } });
      const m = madeOf({ ...d, points: [{ t: d.points[0].t, p: 505 }, { t: d.points[1].t, p: strike }] }, ctx);
      const years = (d.points[1].t - d.points[0].t) / (365 * DAY);
      expect(m?.legs[0].premium).toBeCloseTo(tree(kind === 'call', 505, strike, years, 0.24, 0.04), 1);
      // Half way, 3 % higher: what it is worth then, less what was paid, for 100
      const mid = (d.points[0].t + d.points[1].t) / 2;
      const then = tree(kind === 'call', 520, strike, years / 2, 0.24, 0.04) - (m?.legs[0].premium ?? 0);
      expect((m?.pos.at(520, mid * 1000) ?? 0) / 100).toBeCloseTo(then, 1);
    }
  }, 30_000); // some seconds of arithmetic on a machine with other work
  it('takes a standard deviation of the closes for its volatility and says so', () => {
    const v = realised(ctx, LAST, 20);
    const moves = ctx.bars.slice(-20).map((b) => Math.log(b.close / b.open));
    const mean = moves.reduce((a, b) => a + b) / 20;
    const sd = Math.sqrt(moves.reduce((a, b) => a + (b - mean) ** 2, 0) / 19);
    expect(v?.value).toBeCloseTo(sd * Math.sqrt(252), 6);
    expect(words(draw('option'))).toMatch(/realised over 20 bars[\s\S]*not a quote/);
  });
  it('guesses nothing when there are too few bars', () => {
    const few = stockCtx(8);
    const d = draw('option', 7, {}, few);
    expect(madeOf(d, few)).toBeNull();
    expect(words(d, few)).toContain('Too few bars');
    expect(madeOf({ ...d, data: { ...d.data, vol: 20 } }, few)?.legs[0].premium).toBeGreaterThan(0);
  });
  it('expires with the trading of a day that trades', () => {
    const { days } = marketOf(info);
    for (let i = LAST - 12; i <= LAST; i++) {
      const [, end] = draw('option', i).points;
      expect(days.closing(end.t)).toBe(end.t);
      expect(days.isOpen(days.dayAt(end.t))).toBe(true);
    }
    // Moved by any number of bars it does so again.
    const d = draw('option');
    for (let n = 1; n < 9; n++) {
      const [, end] = moveBy(d, n, 0, ctx).points;
      expect(days.closing(end.t)).toBe(end.t);
    }
  });
  it('has usual strikes', () => {
    expect([12, 60, 512, 1200, 5830, 97_000].map(strikeStep)).toEqual([0.5, 0.1, 1, 5, 5, 50]);
    expect(strikeNear(5831.7)).toBe(5830);
  });
  it('draws the break-even where nothing is won or lost', () => {
    const d = draw('option');
    const m = madeOf(d, ctx);
    if (!m) throw new Error('no position');
    const times = Float64Array.from({ length: 30 }, (_, i) => (d.points[0].t + ((m.end - d.points[0].t) * i) / 29) * 1000);
    for (const log of [false, true]) {
      const g = gridOf(m, times, log);
      expect(g.even).toHaveLength(1);
      for (const [c, price] of g.even[0]) expect(Math.abs(m.pos.at(price, times[c]))).toBeLessThan(0.05);
      const [, last] = g.even[0][g.even[0].length - 1];
      expect(last).toBeCloseTo(m.legs[0].strike + m.legs[0].premium, 3);
      expect(last).toBeCloseTo(m.out.even[0], 3);
    }
  });
  it('turns into every known spread and draws it', () => {
    const d = draw('option');
    for (const id of PLANS) {
      const next = { ...d, ...planLegs(d, ctx, id) };
      const m = madeOf(next, ctx);
      expect(m, id).not.toBeNull();
      expect(planOf(next), id).toBe(id);
      expect(next.points.length - 1, id).toBe(dataOf(next).legs.length);
      expect(words(next), id).toContain('not a quote');
    }
    const condor = madeOf({ ...d, ...planLegs(d, ctx, 'condor') }, ctx);
    expect(condor?.out.even).toHaveLength(2);
    expect(condor?.pos.cost).toBeLessThan(0);
  });
  it('gains and loses legs, but never the last option', () => {
    let d = draw('option');
    expect(removeLeg(d, 0)).toBeNull();
    for (let i = 0; i < 7; i++) d = { ...d, ...addLeg(d, ctx, i % 2 ? 'put' : 'call', -1) };
    expect(dataOf(d).legs).toHaveLength(8);
    expect(addLeg(d, ctx, 'call', 1)).toBeNull();
    d = { ...d, ...removeLeg(d, 2) };
    expect([d.points.length, dataOf(d).legs.length]).toEqual([8, 7]);
    const covered = { ...d, ...planLegs(d, ctx, 'covered') };
    const option = dataOf(covered).legs.findIndex((l) => l.kind !== 'asset');
    expect(removeLeg(covered, option)).toBeNull();
  });
  it('stands damaged data', () => {
    const d = draw('option');
    for (const data of [undefined, {}, { legs: 5 }, { legs: [null] }, { legs: [{ kind: 'x', side: 7, count: -1, premium: 'a' }], vol: 'b' }, { legs: [], vol: -4 }]) {
      const m = madeOf({ ...d, data }, ctx);
      expect(m?.legs).toMatchObject([{ kind: 'call', side: 1, count: 1, from: 'estimate' }]);
    }
  });
  it('keeps all its settings when nothing was changed, and takes each that was', () => {
    const d = { ...draw('option'), ...planLegs(draw('option'), ctx, 'bullCall') };
    const form = tool('option')?.inputs?.(d, ctx);
    if (!form) throw new Error('no settings');
    const change = (f: (v: Values) => void): Drawing => {
      const now = structuredClone(form.values);
      f(now);
      return { ...d, ...form.apply(d, form.values, now, ctx) };
    };
    const leg = (v: Values): Values => (v.legs as Record<string, Values>).l1;
    expect(change(() => undefined).points).toEqual(d.points);
    expect(dataOf(change(() => undefined))).toEqual(dataOf(d));
    expect(change((v) => (leg(v).strike = 555)).points[2].p).toBe(555);
    // A Saturday becomes the Friday before.
    expect(marketOf(info).days.dateOf(change((v) => (leg(v).expiry = '2026-10-17')).points[2].t)).toBe('2026-10-16');
    const paid = change((v) => Object.assign(leg(v), { typed: true, premium: 3.5 }));
    expect(madeOf(paid, ctx)?.legs[1]).toMatchObject({ premium: 3.5, from: 'typed' });
    const vol = change((v) => Object.assign(v, { volFrom: 'typed', vol: 33 }));
    expect(madeOf(vol, ctx)?.vol).toMatchObject({ value: 0.33, from: 'typed' });
    expect(change((v) => (v.entry = 480)).points[0].p).toBe(480);
  });
  it('begins as a call or a put, bought or sold, each of the one tool that older versions know', () => {
    for (const [id, [kind, side]] of Object.entries(STARTS)) {
      const d = draw(id);
      expect(dataOf(d).legs).toEqual([{ kind, side, count: 1 }]);
      expect(tool(id)?.makes ?? id).toBe('option');
      expect(tool('option')?.called?.({ ...d, tool: 'option' })).toBe(`${side === 1 ? 'Long' : 'Short'} ${kind} ${d.points[1].p}`);
    }
  });
  it('reckons with the interest of the bills it was drawn with, else with the typed one', () => {
    const d = draw('option', LAST, { style: { rate: 2 } });
    const rate = (x: Drawing): number => (madeOf(x, ctx)?.world.rate ?? NaN) * 100;
    expect(rate(d)).toBeCloseTo(2);
    const bills = { ...d, data: { ...d.data, bills: { value: 4.12, day: '2026-12-22' } } };
    expect(rate(bills)).toBeCloseTo(4.12);
    expect(words(bills)).toContain('Interest 4.12% a year, US Treasury bills of 2026-12-22');
    const form = tool('option')?.inputs?.(bills, ctx);
    const typed = { ...bills, ...form?.apply(bills, form.values, { ...form.values, rateFrom: 'typed', rate: 3 }, ctx) };
    expect([rate(typed), dataOf(typed).bills, styleOf<{ rate: number }>(typed).rate]).toEqual([3, undefined, 3]);
    const again = tool('option')?.inputs?.(bills, ctx);
    const back = { ...bills, ...again?.apply(bills, again.values, structuredClone(again.values), ctx) };
    expect([rate(back), back.style.rate]).toEqual([expect.closeTo(4.12), undefined]);
    for (const b of [5, {}, { value: 'x', day: 'y' }, { value: 1e9, day: 'y' }, { value: 4 }]) expect(dataOf({ ...d, data: { ...d.data, bills: b } }).bills).toBeUndefined();
  });
  it('goes to the page of the options and comes back as it was', () => {
    for (const id of PLANS) {
      const plain = draw('option', LAST, { style: { paid: 1.5, opacity: 40 } });
      const d = { ...plain, ...planLegs(plain, ctx, id) };
      const draft = draftOf(d, ctx, 'X');
      expect(draft.legs).toHaveLength(d.points.length - 1);
      expect(drawnOf(draft, d.points[0], ctx, d), id).toEqual({ points: d.points, data: d.data, style: d.style });
      // What is changed there is taken over, and nothing else.
      const next = drawnOf({ ...draft, vol: 33, rate: 2, legs: draft.legs.map((l) => ({ ...l, count: 3 })) }, d.points[0], ctx, d);
      expect([next?.points, next?.style, next?.data?.vol]).toEqual([d.points, { opacity: 40, paid: 1.5, rate: 2 }, 33]);
    }
    const over = draftOf(draw('option'), ctx, 'X');
    expect(drawnOf({ ...over, legs: over.legs.map((l) => ({ ...l, expiry: '2020-01-17' })) }, { t: ctx.timeAt(LAST), p: 500 }, ctx)).toBeNull();
  });
  it('takes all legs the page can have', () => {
    const one = draftOf(draw('option'), ctx, 'X');
    const [leg] = one.legs;
    const legs = Array.from({ length: 8 }, (_, i) => ({ ...leg, strike: leg.strike + i, count: i + 1 }));
    // As the page keeps them
    expect(readLook({ draft: { ...one, legs: [...legs, leg] } }).draft.legs).toHaveLength(8);
    const d = draw('option');
    const next = { ...d, ...drawnOf({ ...one, legs }, d.points[0], ctx) };
    expect(madeOf(next, ctx)?.legs.map((l) => [l.strike, l.count])).toEqual(legs.map((l) => [l.strike, l.count]));
    expect(draftOf(next, ctx, 'X').legs).toHaveLength(8);
  });
  it('says what it is worth under the pointer, and nothing beside', () => {
    const d = draw('option');
    const say = tool('option')?.readout;
    const [x0, y0] = [ctx.x(d.points[0].t), ctx.y(d.points[0].p)];
    const [said] = say?.(d, ctx, { x: x0 + 40, y: y0 }) ?? [];
    expect((said as TextShape).text).toMatch(/delta \d+,[\s\S]*Gamma [\d.]+, vega \+[\d.]+, rho \+/);
    expect(say?.(d, ctx, { x: x0 - 5, y: y0 })).toEqual([]);
  });
});

describe('the expected move', () => {
  it('grows with the root of the trading days and rests at weekends', () => {
    const d = draw('expectedmove');
    const c = coneOf(d, ctx);
    if (!c) throw new Error('no cone');
    const { days } = marketOf(info);
    c.at.forEach((i, n) => {
      let open = 0;
      for (let k = c.from + 1; k <= i; k++) if (days.isOpen(days.dayAt(ctx.timeAt(k)))) open++;
      expect(c.width[n]).toBeCloseTo(c.vol.value * Math.sqrt(open / 252), 6);
    });
    expect(new Set(c.width).size).toBeLessThan(c.width.length);
  });
  it('has its edges as prices for alerts', () => {
    const d = draw('expectedmove', LAST, { data: { vol: 20 } });
    const c = coneOf(d, ctx);
    const levels = tool('expectedmove')?.levels?.(d, ctx) ?? [];
    expect(levels.map((l) => l.name)).toEqual(['+1σ', '−1σ', '+2σ', '−2σ', '+3σ', '−3σ']);
    const one = 0.2 * Math.sqrt((c?.days ?? 0) / 252);
    expect(levels[2].price).toBeCloseTo((c?.price ?? 0) * Math.exp(2 * one), 6);
  });
  it('is as long as it was asked to be', () => {
    const d = draw('expectedmove');
    const form = tool('expectedmove')?.inputs?.(d, ctx);
    for (const days of [1, 5, 21, 100]) {
      const next = { ...d, ...form?.apply(d, form.values, { ...form.values, days }, ctx) };
      expect(coneOf(next, ctx)?.days).toBeCloseTo(days, 6);
    }
    const past = draw('expectedmove', 100);
    const own = tool('expectedmove')?.inputs?.(past, ctx);
    const ten = { ...past, ...own?.apply(past, own.values, { ...own.values, days: 10 }, ctx) };
    expect(ctx.index(ten.points[1].t)).toBe(110);
  });
  it('counts past cones as the slow way does', () => {
    const closes = mockBars(200).map((b, i) => b.close * (1 + Math.sin(i * i) / 40));
    for (const perBar of [undefined, 0.02]) {
      const [H, N] = [7, 20];
      const ks = [1, 2, 3];
      const held = [0, 0, 0];
      let cones = 0;
      for (let i = perBar === undefined ? N : 0; i + H < closes.length; i++) {
        const moves = Array.from({ length: N }, (_, k) => Math.log(closes[i - k] / closes[i - k - 1]));
        const mean = moves.reduce((a, b) => a + b, 0) / N;
        const sd = perBar ?? Math.sqrt(moves.reduce((a, b) => a + (b - mean) ** 2, 0) / (N - 1));
        cones++;
        ks.forEach((k, j) => (held[j] += Math.abs(Math.log(closes[i + H] / closes[i])) <= k * sd * Math.sqrt(H) ? 1 : 0));
      }
      const p = pastCones(closes, H, N, ks, perBar);
      expect(p.cones).toBe(cones);
      p.held.forEach((h, j) => expect(h).toBeCloseTo(held[j] / cones, 9));
    }
    expect(pastCones([1, 2, 3], 5, 20, [1])).toEqual({ cones: 0, bars: 3, held: [0] });
  });
  it('says from how many bars it counted', () => {
    expect(words(draw('expectedmove'))).toMatch(/cones that overlap, from the 300 bars loaded/);
    expect(words(draw('expectedmove', 20, {}, stockCtx(24)), stockCtx(24))).toContain('Too few bars loaded');
  });
});
