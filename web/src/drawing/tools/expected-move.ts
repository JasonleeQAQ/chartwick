import { t } from '../../core/i18n';
import { withAlpha } from '../../ui/color';
import type { OptionSpec, Values } from '../../ui/options';
import type { GeoCtx } from '../context';
import type { Pt } from '../geometry';
import { activeLevels, levelProps, makeLevels, type Levels } from '../levels';
import type { Anchor, Drawing } from '../model';
import '../option-messages';
import { defineTools, strokeOf, styleOf, type Handle, type Style, type ToolAction, type ToolInputs } from '../registry';
import { beside, inPane, line, poly, text, type Shape } from '../shapes';
import { percent } from '../stats';
import { BLUE, fillDefaults, lineDefaults, lineProps, ORANGE, PURPLE } from '../style';
import { aheadOf, daysBetween, daysOf, daysPerBar, typedVol, volAt, volText, type Vol } from '../volatility';
import { readVol, volInputs } from './option-inputs';

export interface MoveStyle extends Style {
  levels: Levels;
  opacity: number;
  volBars: number;
  /** The cone begins at the close of its bar, or at the price of its anchor. */
  start: 'close' | 'price';
  labels: boolean;
  past: boolean;
  showPrices: boolean;
}

const levels = makeLevels([
  [1, true, BLUE],
  [2, true, PURPLE],
  [3, true, ORANGE],
]);

export interface Cone {
  from: number;
  to: number;
  price: number;
  vol: Vol;
  /** Trading days from its start to its end */
  days: number;
  /** Bars, and for each the width of one deviation in logarithms */
  at: number[];
  width: number[];
}

const MOST_STEPS = 240;
const kept = new WeakMap<Drawing, { key: string; cone: Cone | null }>();

/** A bar is over when the next one begins. */
const closeOf = (ctx: GeoCtx, i: number): number => ctx.timeAt(i + 1);

export function coneOf(d: Drawing, ctx: GeoCtx): Cone | null {
  const [a, b] = d.points;
  if (!b) return null;
  const s = styleOf<MoveStyle>(d);
  const from = ctx.index(a.t);
  const to = Math.max(from + 1, ctx.index(b.t));
  const key = `${ctx.version}|${ctx.bars.length}|${from}|${to}|${ctx.market?.contract}`;
  const old = kept.get(d);
  if (old?.key === key) return old.cone;
  const vol = volAt(ctx, from, s.volBars, typedVol(d.data?.vol));
  const price = (s.start === 'close' ? ctx.bars[from]?.close : undefined) ?? a.p;
  let cone: Cone | null = null;
  if (vol && price > 0) {
    const market = daysOf(ctx);
    const begin = closeOf(ctx, from);
    const step = Math.max(1, Math.ceil((to - from) / MOST_STEPS));
    const at: number[] = [];
    for (let i = from; i < to; i += step) at.push(i);
    at.push(to);
    const days = at.map((i) => (i === from ? 0 : Math.max(0, daysBetween(ctx, begin, closeOf(ctx, i)))));
    cone = { from, to, price, vol, at, days: days[days.length - 1], width: days.map((n) => vol.value * Math.sqrt(n / market.aYear)) };
  }
  kept.set(d, { key, cone });
  return cone;
}

/** Price at a number of deviations, on the way between two bars */
function edgeAt(c: Cone, i: number, k: number): number {
  const n = c.at.findIndex((x) => x >= i);
  if (n <= 0) return c.price * Math.exp(k * c.width[n < 0 ? c.width.length - 1 : 0]);
  const part = (i - c.at[n - 1]) / (c.at[n] - c.at[n - 1]);
  return c.price * Math.exp(k * (c.width[n - 1] + (c.width[n] - c.width[n - 1]) * part));
}

export interface Past {
  /** Cones that were counted, and the bars they were counted from */
  cones: number;
  bars: number;
  /** For each number of deviations the share whose last close lay inside */
  held: number[];
}

/**
 * How cones of the same length, begun at every bar that is loaded, turned out. Each has the volatility that was
 * known at its own bar (or the typed one). `bars` is their length.
 */
export function pastCones(closes: readonly number[], bars: number, volBars: number, ks: readonly number[], perBar?: number): Past {
  const n = closes.length;
  const held = ks.map(() => 0);
  const logs = closes.map((c) => (c > 0 ? Math.log(c) : NaN));
  // Sums from the first bar on: a deviation then costs the same for ten bars and for a thousand.
  const sum = [0];
  const squares = [0];
  for (let i = 1; i < n; i++) {
    const r = logs[i] - logs[i - 1];
    sum.push(sum[i - 1] + (Number.isFinite(r) ? r : 0));
    squares.push(squares[i - 1] + (Number.isFinite(r) ? r * r : 0));
  }
  let cones = 0;
  for (let i = perBar === undefined ? volBars : 0; i + bars < n; i++) {
    let one = perBar;
    if (one === undefined) {
      const total = sum[i] - sum[i - volBars];
      one = Math.sqrt(Math.max(0, squares[i] - squares[i - volBars] - (total * total) / volBars) / (volBars - 1));
    }
    const way = Math.abs(logs[i + bars] - logs[i]);
    if (!Number.isFinite(way) || !(one > 0)) continue;
    cones++;
    ks.forEach((k, j) => {
      if (way <= k * one * Math.sqrt(bars)) held[j]++;
    });
  }
  return { cones, bars: n, held: held.map((h) => (cones > 0 ? h / cones : 0)) };
}

const counted = new WeakMap<Cone, Past>();
function pastOf(d: Drawing, c: Cone, ctx: GeoCtx): Past {
  let p = counted.get(c);
  if (p) return p;
  const s = styleOf<MoveStyle>(d);
  const perBar = daysPerBar(ctx);
  const market = daysOf(ctx);
  const typed = c.vol.from === 'typed' ? c.vol.value * Math.sqrt(perBar / market.aYear) : undefined;
  p = pastCones(ctx.bars.map((b) => b.close), Math.max(1, Math.round(c.days / perBar)), s.volBars, activeLevels(s.levels).map((l) => l.v), typed);
  counted.set(c, p);
  return p;
}

const sigma = (k: number): string => `${Number(k.toFixed(2))}σ`;
const lengthText = (days: number): string => {
  const n = days >= 10 ? Math.round(days) : Number(days.toFixed(days < 1 ? 2 : 1));
  return t(n === 1 ? 'dr.em.day' : 'dr.em.days', { n });
};

function rows(d: Drawing, c: Cone, ctx: GeoCtx): string[] {
  const s = styleOf<MoveStyle>(d);
  const v = volText(c.vol.value);
  const out = [
    t('dr.em.title', { days: lengthText(c.days), date: ctx.time(ctx.timeAt(c.to)) }),
    c.vol.from === 'typed' ? t('dr.vol.typed', { v }) : t('dr.vol.realised', { v, n: c.vol.bars }),
  ];
  if (s.past) {
    const p = pastOf(d, c, ctx);
    if (p.cones < 10) out.push(t('dr.em.pastFew', { bars: p.bars }));
    else out.push(t('dr.em.past', { held: activeLevels(s.levels).map((l, i) => `${sigma(l.v)} ${percent(p.held[i], 0)}`).join(', ') }), t('dr.em.pastFrom', { n: p.cones, bars: p.bars }));
  }
  out.push(t('dr.em.model'));
  return out;
}

function geometry(d: Drawing, ctx: GeoCtx): Shape[] {
  const s = styleOf<MoveStyle>(d);
  if (d.points.length < 2) return [];
  const c = coneOf(d, ctx);
  const color = s.textColor || ctx.textColor;
  const box = { pad: 6, radius: 4, bg: withAlpha(ctx.bgColor, 0.85), border: withAlpha(ctx.textColor, 0.6), part: 'stats' };
  const [A, B] = d.points;
  if (!c) {
    const [x, y] = [ctx.x(A.t), ctx.y(A.p)];
    return [line({ x, y }, { x: ctx.x(B.t), y }, { ...strokeOf(s), color: s.color }), text(x, y - 6, t('dr.vol.none'), s.fontSize, color, { h: 'left', v: 'bottom', wrap: 260, ...box })];
  }
  const x = (i: number): number => ctx.x(A.t) + (i - c.from) * ctx.spacing;
  const list = activeLevels(s.levels);
  const edge = (k: number): Pt[] => c.at.map((i, n) => ({ x: x(i), y: ctx.y(c.price * Math.exp(k * c.width[n])) }));
  const out: Shape[] = [];
  const lines: Shape[] = [];
  // The widest first: the others lie on it.
  for (const l of list.slice().reverse()) {
    const [up, down] = [edge(l.v), edge(-l.v)];
    if (s.fill) out.push(poly([...up, ...down.slice().reverse()], { closed: true, fill: withAlpha(l.c, s.opacity / 100), part: `level:${l.v}` }));
    for (const pts of [up, down]) lines.push(poly(pts, { stroke: { ...strokeOf(s), color: l.c }, part: `level:${l.v}` }));
  }
  const [x0, x1, y0] = [x(c.from), x(c.to), ctx.y(c.price)];
  out.push(...lines, line({ x: x0, y: y0 }, { x: x1, y: y0 }, { color: s.color, width: 1, dash: 'dashed' }, { part: 'middle' }));
  let [low, high] = [y0, y0];
  const taken: number[] = [];
  for (const l of list) {
    for (const k of [l.v, -l.v]) {
      const price = edgeAt(c, c.to, k);
      const y = ctx.y(price);
      [low, high] = [Math.max(low, y), Math.min(high, y)];
      // Of prices that would cover each other the nearer ones are written.
      if (!s.labels || taken.some((v) => Math.abs(v - y) < s.fontSize * 1.3 + 2)) continue;
      taken.push(y);
      out.push(
        inPane(text(x1 + 6, y, `${k > 0 ? '+' : '−'}${sigma(l.v)}  ${ctx.price(price)} (${percent(price / c.price - 1, 1)})`, s.fontSize, l.c, { h: 'left', v: 'middle', pad: 2, bg: withAlpha(ctx.bgColor, 0.7), part: `level:${l.v}` }), x0, x1, ctx),
      );
    }
  }
  if (!s.labels && !ctx.active) return out;
  const all = rows(d, c, ctx);
  const shown = (ctx.w < 500 && !ctx.active ? [all[0], all[all.length - 1]] : all).join('\n');
  const height = shown.split('\n').length * s.fontSize * 1.3 + 12;
  const inside = low + 6 + height > ctx.h && high < ctx.h;
  out.push(inPane(text(x0, inside ? ctx.h - 4 : low + 6, shown, s.fontSize, color, { h: 'left', v: inside ? 'bottom' : 'top', ...box }), x0, x1, ctx));
  return out;
}

/** How far the place under the pointer is from the start, in deviations of that bar */
function readout(d: Drawing, ctx: GeoCtx, at: Pt): Shape[] {
  const c = coneOf(d, ctx);
  if (!c) return [];
  const i = c.from + (at.x - ctx.x(d.points[0].t)) / ctx.spacing;
  if (i <= c.from || i > c.to) return [];
  const price = ctx.p(at.y);
  const one = Math.log(edgeAt(c, i, 1) / c.price);
  if (!(one > 0) || !(price > 0)) return [];
  const k = Math.log(price / c.price) / one;
  const most = Math.max(1, ...activeLevels(styleOf<MoveStyle>(d).levels).map((l) => l.v));
  if (Math.abs(k) > most * 1.02) return [];
  const value = [
    `${ctx.price(price)} = ${k < 0 ? '−' : '+'}${Math.abs(k).toFixed(2)}σ`,
    `±1σ ${ctx.price(edgeAt(c, i, -1))} – ${ctx.price(edgeAt(c, i, 1))}`,
    ctx.time(ctx.timeAt(Math.round(i))),
  ].join('\n');
  return [beside(at, value, withAlpha('#434651', 0.95), ctx)];
}

function handles(d: Drawing, ctx: GeoCtx): Handle[] {
  const [a, b] = d.points;
  const y = ctx.y(coneOf(d, ctx)?.price ?? a.p);
  return [{ id: 'start', x: ctx.x(a.t), y }, ...(b ? [{ id: 'end', x: ctx.x(b.t), y, square: true, cursor: 'ew-resize' }] : [])];
}

function moveHandle(d: Drawing, handle: string, to: Pt, ctx: GeoCtx): Partial<Drawing> {
  const [a, b] = d.points;
  const time = ctx.t(to.x);
  if (handle === 'end') return { points: [a, { t: Math.max(time, ctx.timeAt(ctx.index(a.t) + 1)), p: a.p }] };
  const p = ctx.p(to.y);
  return { points: [{ t: Math.min(time, ctx.timeAt(ctx.index(b.t) - 1)), p }, { t: b.t, p }] };
}

function inputs(d: Drawing, ctx: GeoCtx): ToolInputs {
  const [a] = d.points;
  const s = styleOf<MoveStyle>(d);
  const c = coneOf(d, ctx);
  const vol = volInputs(ctx, ctx.index(a.t), s.volBars, typedVol(d.data?.vol));
  const begin = closeOf(ctx, ctx.index(a.t));
  const days = Math.max(1, Math.round(c?.days ?? 21));
  return {
    specs: [{ key: 'days', label: 'dr.em.length', kind: 'int', min: 1, max: 2520, group: 'dr.em.cone' }, ...vol.specs],
    values: { days, ...vol.values },
    note: `${t('dr.em.note')} ${vol.note}`,
    apply: (x, was: Values, now: Values) => {
      const [from, to] = x.points;
      return {
        points: now.days === was.days ? x.points : [from, { t: endAfter(ctx, begin, Number(now.days)), p: to.p }],
        data: { ...x.data, vol: readVol(now) },
      };
    },
  };
}

/** The bar that is over `n` trading days after a time: as far as the chart has it, else by its future steps. */
function endAfter(ctx: GeoCtx, begin: number, n: number): number {
  let [lo, hi] = [ctx.index(begin) - 1, ctx.index(begin) + Math.ceil((n * 2 + 14) / Math.min(1, daysPerBar(ctx))) * 4];
  // Trading days only grow with the bars.
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2);
    if (daysBetween(ctx, begin, closeOf(ctx, mid)) >= n - 1e-6) hi = mid;
    else lo = mid;
  }
  return ctx.timeAt(hi);
}

const LENGTHS = [5, 10, 21, 63];
const BARS = [20, 60, 120, 250];

function menu(d: Drawing): ToolAction[] {
  const s = styleOf<MoveStyle>(d);
  const style = (patch: Values): Partial<Drawing> => ({ style: { ...d.style, ...patch } });
  return [
    {
      id: 'length',
      label: 'dr.em.lengthMenu',
      submenu: LENGTHS.map((n) => ({
        id: `length.${n}`,
        label: t('dr.em.days', { n }),
        checked: Math.abs((kept.get(d)?.cone?.days ?? 0) - n) < 0.01,
        apply: (x, ctx) => ({ points: [x.points[0], { t: endAfter(ctx, closeOf(ctx, ctx.index(x.points[0].t)), n), p: x.points[0].p }] }),
      })),
    },
    {
      id: 'bars',
      label: 'dr.vol.realisedOver',
      submenu: BARS.map((n) => ({ id: `bars.${n}`, label: t('dr.bars', { n }), checked: s.volBars === n && d.data?.vol === undefined, apply: (x) => ({ ...style({ volBars: n }), data: { ...x.data, vol: undefined } }) })),
    },
    { id: 'past', label: 'dr.em.showPast', checked: s.past, apply: () => style({ past: !s.past }) },
  ];
}

const props: OptionSpec[] = [
  { key: 'volBars', label: 'dr.vol.bars', tooltip: 'dr.vol.bars.tip', kind: 'int', min: 10, max: 1000, group: 'dr.inputs' },
  { key: 'start', label: 'dr.em.start', kind: 'select', group: 'dr.inputs', choices: ['close', 'price'].map((v) => ({ value: v, label: `dr.em.start.${v}` })) },
  { key: 'past', label: 'dr.em.showPast', kind: 'bool', group: 'dr.inputs' },
  ...levelProps(levels, { group: 'dr.em.deviations' }),
  ...lineProps.map((p, i) => ({ ...p, ...(i === 0 ? { label: 'dr.em.middle', group: 'dr.look' } : {}) })),
  { key: 'fill', label: 'dr.background', kind: 'bool' },
  { key: 'opacity', label: 'dr.opacity', kind: 'range', min: 0, max: 100, inline: true, when: (v) => v.fill === true },
  { key: 'labels', label: 'dr.pos.labels', kind: 'bool' },
  { key: 'showPrices', label: 'dr.showPrice', kind: 'bool' },
  { key: 'textColor', label: 'dr.text', kind: 'color', opacity: true, allowEmpty: true },
  { key: 'fontSize', label: 'dr.fontSize', kind: 'fontSize', inline: true },
];

defineTools({
  id: 'expectedmove',
  title: 'tool.expectedmove',
  icon: 'draw-expectedmove',
  group: 'forecast',
  section: 'dr.section.options',
  points: 1,
  mainOnly: true,
  quietAxis: true,
  defaults: {
    ...lineDefaults('#787b86', 1),
    ...fillDefaults(''),
    levels,
    opacity: 10,
    volBars: 20,
    start: 'close',
    labels: true,
    past: true,
    showPrices: false,
    textColor: '',
    fontSize: 12,
  },
  props,
  reach: () => ({ sides: 460 }),
  complete: ([a], ctx): Anchor[] => {
    const p = ctx.bars[ctx.index(a.t)]?.close ?? a.p;
    return [{ t: a.t, p }, { t: ctx.timeAt(aheadOf(ctx, a.t, 30 * 86_400)), p }];
  },
  geometry,
  readout,
  handles,
  moveHandle,
  axisPrices: (d, ctx) => {
    const s = styleOf<MoveStyle>(d);
    const c = s.showPrices && ctx ? coneOf(d, ctx) : null;
    return c ? activeLevels(s.levels).flatMap((l) => [l.v, -l.v].map((k) => ({ price: edgeAt(c, c.to, k), color: l.c }))) : [];
  },
  levels: (d, ctx) => {
    const c = coneOf(d, ctx);
    return c ? activeLevels(styleOf<MoveStyle>(d).levels).flatMap((l) => [l.v, -l.v].map((k) => ({ name: `${k > 0 ? '+' : '−'}${sigma(l.v)}`, price: edgeAt(c, c.to, k) }))) : [];
  },
  stats: (d, ctx) => {
    const c = coneOf(d, ctx);
    if (!c) return [];
    return [...rows(d, c, ctx), ...activeLevels(styleOf<MoveStyle>(d).levels).map((l) => `±${sigma(l.v)}: ${ctx.price(edgeAt(c, c.to, -l.v))} – ${ctx.price(edgeAt(c, c.to, l.v))}`)];
  },
  menu,
  inputs,
});
