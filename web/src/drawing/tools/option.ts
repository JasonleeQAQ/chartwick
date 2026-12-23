import { PLANS, type Leg } from '../../features/options/model';
import { formatPrice } from '../../core/format';
import { t } from '../../core/i18n';
import { parseColor, withAlpha } from '../../ui/color';
import type { OptionSpec } from '../../ui/options';
import type { GeoCtx } from '../context';
import type { Pt } from '../geometry';
import type { Anchor, Drawing } from '../model';
import '../option-messages';
import { defineTools, strokeOf, styleOf, type Handle, type ToolAction } from '../registry';
import type { Surface } from '../render';
import { beside, inPane, line, poly, text, type Shape } from '../shapes';
import { duration, percent } from '../stats';
import { BLUE, GREEN, lineDefaults, lineProps, RED } from '../style';
import { aheadOf, daysOf, volText } from '../volatility';
import { optionInputs } from './option-inputs';
import { addLeg, changeLegs, COLS, dataOf, expiryAt, gridOf, madeOf, MOST_LEGS, partsOf, planLegs, planOf, removeLeg, ROWS, strikeNear, unpriced, type Grid, type Made, type OptionStyle, type OwnLeg } from './option-model';

const amount = (v: number): string => formatPrice(v, Math.abs(v) >= 100_000 ? 0 : 2);
const signed = (v: number): string => `${v < 0 ? '−' : v > 0 ? '+' : ''}${amount(Math.abs(v))}`;
const premium = (v: number): string => formatPrice(v, v < 1 ? 4 : 2);

/** 'Long call 510', '−2 × put 480' */
function legName(l: Pick<Leg, 'kind' | 'side' | 'count' | 'strike'>, ctx: GeoCtx): string {
  const name = t(`dr.opt.${l.side === 1 ? 'long' : 'short'}.${l.kind}`);
  return `${l.count === 1 ? '' : `${l.count} × `}${name}${l.kind === 'asset' ? '' : ` ${ctx.price(l.strike)}`}`;
}
const dateOf = (sec: number, ctx: GeoCtx): string => (ctx.market ? daysOf(ctx).dateOf(sec) : ctx.time(sec));

// --- The place on the screen --------------------------------------------------------

interface Box {
  x0: number;
  x1: number;
  /** Heights of the highest and the lowest price */
  top: number;
  bottom: number;
}
const boxOf = (m: Made, ctx: GeoCtx): Box => {
  const x0 = ctx.x(m.entry.t);
  return { x0, x1: Math.max(x0 + Math.min(8, ctx.spacing), ctx.x(m.end)), top: ctx.y(m.high), bottom: ctx.y(m.low) };
};

/** Time at a part of the way from the entry to the expiry: the way of the bars, so weekends that are over take no room. */
function timeAt(m: Made, ctx: GeoCtx, k: number): number {
  const [i0, i1] = [ctx.index(m.entry.t), ctx.index(m.end)];
  if (k >= 1 || i1 <= i0) return m.entry.t + (m.end - m.entry.t) * Math.min(1, k);
  const at = (part: number): number => ctx.tf(ctx.x(m.entry.t) + (i1 - i0) * part * ctx.spacing);
  const [from, to] = [at(0), at(1)];
  // The bar of the last day opens before the option ends.
  return to > from ? m.entry.t + ((at(k) - from) * (m.end - m.entry.t)) / (to - from) : m.entry.t;
}

// --- The surface --------------------------------------------------------------------

interface Picture {
  key: string;
  grid: Grid;
  image?: HTMLCanvasElement;
  colors?: string;
}
const pictures = new WeakMap<Made, Picture>();

function pictureOf(m: Made, ctx: GeoCtx): Picture {
  const times = Float64Array.from({ length: COLS }, (_, i) => Math.round(timeAt(m, ctx, i / (COLS - 1)) * 1000));
  // Zooming moves the times by parts of a second; the picture is the same.
  const key = `${ctx.log}|${Array.from(times, (v) => Math.round(v / 60_000)).join()}`;
  let p = pictures.get(m);
  if (p?.key !== key) pictures.set(m, (p = { key, grid: gridOf(m, times, ctx.log) }));
  return p;
}

/** One dot for each figure; the browser makes it large and smooth. */
function imageOf(p: Picture, s: OptionStyle): HTMLCanvasElement {
  const colors = `${s.targetColor}|${s.stopColor}|${s.opacity}`;
  if (p.image && p.colors === colors) return p.image;
  const el = p.image ?? document.createElement('canvas');
  el.width = COLS;
  el.height = ROWS;
  const g = el.getContext('2d');
  if (g) {
    const { values, most } = p.grid;
    const data = g.createImageData(COLS, ROWS);
    const [win, lose] = [s.targetColor, s.stopColor].map((c) => parseColor(c) ?? { r: 128, g: 128, b: 128, a: 1 });
    values.forEach((v, i) => {
      const c = v >= 0 ? win : lose;
      // The root lets small amounts be seen beside large ones.
      data.data.set([c.r, c.g, c.b, 255 * c.a * (s.opacity / 100) * Math.sqrt(most > 0 ? Math.abs(v) / most : 0)], i * 4);
    });
    g.putImageData(data, 0, 0);
  }
  p.colors = colors;
  return (p.image = el);
}

function paint(g: Surface, image: HTMLCanvasElement, { x0, x1, top, bottom }: Box): void {
  const { ctx } = g;
  const h = (bottom - top) * g.vpr;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.translate(x0 * g.hpr, top * g.vpr);
  // On a scale that stands on its head the highest price is below.
  if (h < 0) ctx.scale(1, -1);
  ctx.drawImage(image, 0.5, 0.5, COLS - 1, ROWS - 1, 0, 0, (x1 - x0) * g.hpr, Math.abs(h));
}

// --- Texts ----------------------------------------------------------------------------

function volLine(m: Made): string {
  const v = volText(m.vol?.value ?? 0);
  return m.vol?.from === 'typed' ? t('dr.vol.typed', { v }) : t('dr.vol.realised', { v, n: m.vol?.bars ?? 0 });
}

/** Won or lost at the newest bar, or at the expiry once it is over */
function nowLine(m: Made, ctx: GeoCtx): string {
  const last = ctx.bars.length - 1;
  const end = ctx.index(m.end);
  const over = last > end;
  const bar = ctx.bars[Math.min(last, end)];
  if (!bar || last <= ctx.index(m.entry.t)) return '';
  const v = m.pos.at(bar.close, over ? m.end * 1000 : Math.min(m.end, ctx.timeAt(last)) * 1000);
  return t(over ? 'dr.opt.over' : 'dr.opt.now', { price: ctx.price(bar.close), v: signed(v) });
}

function rows(m: Made, ctx: GeoCtx): string[] {
  const { out, legs, pos, own } = m;
  const time = duration(m.end - m.entry.t);
  const later = legs.some((l) => l.kind !== 'asset' && Number(l.expiry) > m.end);
  const typed = own.legs.some((l) => l.kind !== 'asset' && l.premium !== undefined);
  const cost = legs.some((l) => l.kind !== 'asset') ? pos.cost : 0;
  return [
    ...legs.map((l) => `${legName(l, ctx)}${l.kind === 'asset' ? '' : `, ${premium(l.premium)}`}${later && l.kind !== 'asset' ? `, ${dateOf(Number(l.expiry), ctx)}` : ''}`),
    t('dr.opt.expires', { date: dateOf(m.end, ctx), time }),
    t(`dr.opt.${cost < 0 ? 'received' : 'paid'}.${typed ? 'typed' : 'model'}`, { v: amount(Math.abs(cost)) }),
    volLine(m),
    t('dr.opt.most', { win: out.most === null ? t('dr.opt.noLimit') : signed(out.most), lose: out.least === null ? t('dr.opt.noLimit') : signed(out.least) }),
    out.even.length > 0 ? t('dr.opt.even', { v: out.even.map((p) => ctx.price(p)).join(' / ') }) : '',
    nowLine(m, ctx),
    t('dr.opt.model'),
  ].filter(Boolean);
}

function geometry(d: Drawing, ctx: GeoCtx): Shape[] {
  const s = styleOf<OptionStyle>(d);
  if (d.points.length < 2) return [];
  const m = madeOf(d, ctx);
  const look = (color: string): object => ({ bg: withAlpha(ctx.bgColor, 0.85), border: withAlpha(color, 0.6), pad: 6, radius: 4 });
  if (!m) {
    const [a, b] = d.points;
    const [x, y] = [ctx.x(a.t), ctx.y(a.p)];
    return [
      line({ x, y }, { x: ctx.x(b.t), y: ctx.y(b.p) }, { color: s.color, width: 1, dash: 'dashed' }),
      text(x, y - 6, t('dr.vol.none'), s.fontSize, s.textColor || ctx.textColor, { h: 'left', v: 'bottom', part: 'stats', wrap: 260, ...look(s.color) }),
    ];
  }
  const box = boxOf(m, ctx);
  const { x0, x1, top, bottom } = box;
  const p = pictureOf(m, ctx);
  const soft = withAlpha(ctx.textColor, 0.45);
  const out: Shape[] = [
    {
      k: 'area',
      a: { x: x0, y: top },
      b: { x: x1, y: bottom },
      part: 'surface',
      paint: (g) => paint(g, imageOf(p, s), box),
      inside: () => true,
    },
    line({ x: x0, y: top }, { x: x0, y: bottom }, { color: soft, width: 1 }, { part: 'entry' }),
    line({ x: x1, y: top }, { x: x1, y: bottom }, { color: soft, width: 1 }, { part: 'expiry' }),
  ];
  const size = s.fontSize;
  const color = s.textColor || ctx.textColor;
  /** Prices at the right edge; one that would cover another is left out. */
  const taken: number[] = [];
  const tag = (price: number, value: string, part: string, c: string): void => {
    const y = ctx.y(price);
    if (s.labels === 'none' && !ctx.active) return;
    if (taken.some((v) => Math.abs(v - y) < size * 1.3 + 4)) return;
    taken.push(y);
    out.push(inPane(text(x1 + 6, y, value, size, c, { h: 'left', v: 'middle', pad: 2, bg: withAlpha(ctx.bgColor, 0.7), part }), x0, x1, ctx));
  };
  for (const price of m.out.even) tag(price, t('dr.opt.evenAt', { v: ctx.price(price), pct: percent(price / m.entry.p - 1) }), 'even', s.color);
  m.legs.forEach((l, i) => {
    if (l.kind === 'asset') return;
    const y = ctx.y(l.strike);
    const x2 = ctx.x(Number(l.expiry));
    out.push(line({ x: x0, y }, { x: Math.max(x1, x2), y }, { color: l.side === 1 ? s.targetColor : s.stopColor, width: 1, dash: 'dashed' }, { part: `leg:${i}` }));
    if (x2 > x1) out.push(line({ x: x2, y: y - 14 }, { x: x2, y: y + 14 }, { color: soft, width: 1 }, { part: `leg:${i}` }));
    else tag(l.strike, legName(l, ctx), `leg:${i}`, color);
  });
  const stroke = strokeOf(s);
  for (const piece of p.grid.even) {
    if (piece.length > 1) out.push(poly(piece.map(([c, price]) => ({ x: x0 + ((x1 - x0) * c) / (COLS - 1), y: ctx.y(price) })), { stroke, part: 'even' }));
  }
  if (s.labels === 'none' && !ctx.active) return out;
  const all = rows(m, ctx);
  // A phone has no room for all of it; the rest is in the settings and in what is copied.
  const brief = s.labels === 'compact' || ctx.w < 500;
  const shown = brief ? [...m.legs.map((l) => legName(l, ctx)), t('dr.opt.expires', { date: dateOf(m.end, ctx), time: duration(m.end - m.entry.t) }), t('dr.opt.model.short')] : all;
  const [upper, lower] = [Math.min(top, bottom), Math.max(top, bottom)];
  const height = shown.length * size * 1.3 + 12;
  // Below the picture, or inside at its foot when the pane ends there.
  const inside = lower + 6 + height > ctx.h && upper < ctx.h;
  out.push(
    inPane(text(x0, inside ? Math.max(ctx.h - 4, upper + height) : lower + 6, shown.join('\n'), size, color, { h: 'left', v: inside ? 'bottom' : 'top', part: 'stats', ...look(ctx.textColor) }), x0, x1, ctx),
  );
  return out;
}

/** Won or lost at the time and the price under the pointer, and what the options are worth there */
function readout(d: Drawing, ctx: GeoCtx, at: Pt): Shape[] {
  const m = madeOf(d, ctx);
  if (!m) return [];
  const s = styleOf<OptionStyle>(d);
  const { x0, x1, top, bottom } = boxOf(m, ctx);
  if (at.x < x0 || at.x > x1 || at.y < Math.min(top, bottom) || at.y > Math.max(top, bottom)) return [];
  const time = timeAt(m, ctx, (at.x - x0) / (x1 - x0)) * 1000;
  const price = ctx.p(at.y);
  const v = m.pos.at(price, time);
  const g = m.pos.greeks(price, time);
  const paid = Math.abs(m.pos.cost);
  const share = paid > 0.005 && m.legs.every((l) => l.kind !== 'asset') ? ` (${percent(v / paid, 0)})` : '';
  const value = [
    `${signed(v)}${share}`,
    `${ctx.price(price)} · ${dateOf(time / 1000, ctx)}`,
    t('dr.opt.worth', { v: amount(v + m.pos.cost), delta: g.delta.toFixed(Math.abs(g.delta) < 10 ? 2 : 0), theta: signed(g.theta) }),
  ].join('\n');
  return [beside(at, value, withAlpha(v >= 0 ? s.targetColor : s.stopColor, 0.95), ctx)];
}

// --- Grips ------------------------------------------------------------------------------

/** One grip for all legs of the same strike, and one for all of the same expiry: a straddle stays one. */
function handles(d: Drawing, ctx: GeoCtx): Handle[] {
  const { entry, ends, legs } = partsOf(d);
  const [x0, y0] = [ctx.x(entry.t), ctx.y(entry.p)];
  const out: Handle[] = [{ id: 'entry', x: x0, y: y0 }];
  const first = Math.min(...ends.filter((_, i) => legs[i].kind !== 'asset').map((p) => p.t));
  const seen = new Set<string>();
  // In the middle of what can be seen of the line
  const [a, b] = [Math.max(x0, 0), Math.min(ctx.x(first), ctx.w)];
  const middle = b > a ? (a + b) / 2 : (x0 + ctx.x(first)) / 2;
  ends.forEach((p, i) => {
    if (legs[i].kind === 'asset') return;
    const [strike, expiry] = [`strike ${p.p}`, `expiry ${p.t}`];
    const y = ctx.y(p.p);
    if (!seen.has(strike)) out.push({ id: `strike:${i}`, x: middle, y, square: true, cursor: 'ns-resize' });
    if (!seen.has(expiry)) out.push({ id: `expiry:${i}`, x: ctx.x(p.t), y: p.t === first ? Math.max(12, Math.min(ctx.h - 12, y0)) : y, square: true, cursor: 'ew-resize' });
    seen.add(strike).add(expiry);
  });
  return out;
}

function moveHandle(d: Drawing, handle: string, to: Pt, ctx: GeoCtx, shift: boolean): Partial<Drawing> {
  const { entry, ends, legs } = partsOf(d);
  const [what, n] = handle.split(':');
  const own = ends[Number(n)];
  const option = (i: number): boolean => legs[i].kind !== 'asset';
  if (what === 'strike' && own) {
    const raw = ctx.p(to.y);
    // Shift: between the usual strikes
    const p = shift ? raw : strikeNear(raw);
    return { points: [entry, ...ends.map((e, i) => (option(i) && e.p === own.p ? { t: e.t, p } : e))] };
  }
  if (what === 'expiry' && own) {
    const time = expiryAt(ctx, ctx.t(to.x), entry.t);
    return { points: [entry, ...ends.map((e, i) => (option(i) && e.t === own.t ? { t: time, p: e.p } : e))] };
  }
  const first = Math.min(...ends.filter((_, i) => option(i)).map((p) => p.t));
  const next: Anchor = { t: Math.min(ctx.t(to.x), ctx.timeAt(ctx.index(first) - 1)), p: ctx.p(to.y) };
  return { points: [next, ...ends.map((e, i) => (option(i) ? e : { ...next }))] };
}

function settle(d: Drawing, ctx: GeoCtx, upright: boolean): Drawing {
  const { entry, ends, legs } = partsOf(d);
  return { ...d, points: [entry, ...ends.map((e, i): Anchor => (legs[i].kind === 'asset' ? { ...entry } : { t: expiryAt(ctx, e.t, entry.t), p: upright ? strikeNear(e.p) : e.p }))] };
}

// --- Menu ---------------------------------------------------------------------------------

const turned = (l: OwnLeg): OwnLeg => ({ ...l, side: l.side === 1 ? -1 : 1 });

function menu(d: Drawing, part?: string): ToolAction[] {
  const { legs, vol } = dataOf(d);
  const many = legs.length > 1;
  // On a line of a leg the entries are about that leg.
  const at = part?.startsWith('leg:') ? Number(part.slice(4)) : 0;
  const leg = legs[at];
  const name = (i: number): string => `${t(`dr.opt.${legs[i].side === 1 ? 'long' : 'short'}.${legs[i].kind}`)}${legs[i].kind === 'asset' ? '' : ` ${Number(d.points[i + 1].p.toPrecision(8))}`}`;
  const out: ToolAction[] = [];
  if (leg && leg.kind !== 'asset' && (!many || part?.startsWith('leg:'))) {
    out.push(
      { id: 'kind', label: leg.kind === 'call' ? 'dr.opt.toPut' : 'dr.opt.toCall', icon: 'swap', apply: (x) => changeLegs(x, (l, i) => (i === at ? { ...unpriced(l), kind: leg.kind === 'call' ? 'put' : 'call' } : l)) },
      { id: 'side', label: leg.side === 1 ? 'dr.opt.toShort' : 'dr.opt.toLong', icon: 'swap', apply: (x) => changeLegs(x, (l, i) => (i === at ? turned(l) : l)) },
    );
  } else if (many) out.push({ id: 'sides', label: 'dr.opt.turn', icon: 'swap', apply: (x) => changeLegs(x, turned) });
  out.push({ id: 'plan', label: 'dr.opt.plans', submenu: PLANS.map((id) => ({ id: `plan.${id}`, label: `dr.opt.plan.${id}`, checked: planOf(d) === id, apply: (x, ctx) => planLegs(x, ctx, id) })) });
  if (legs.length < MOST_LEGS) {
    out.push({
      id: 'add',
      label: 'dr.opt.addLeg',
      icon: 'plus',
      submenu: (['call', 'put'] as const).flatMap((kind) => ([1, -1] as const).map((side): ToolAction => ({ id: `add.${kind}.${side}`, label: `dr.opt.${side === 1 ? 'long' : 'short'}.${kind}`, apply: (x, ctx) => addLeg(x, ctx, kind, side) }))),
    });
  }
  const can = legs.map((_, i) => i).filter((i) => removeLeg(d, i));
  if (many && can.length > 0) out.push({ id: 'drop', label: 'dr.opt.dropLeg', icon: 'minus', submenu: can.map((i) => ({ id: `drop.${i}`, label: `${i + 1}. ${name(i)}`, apply: (x) => removeLeg(x, i) })) });
  if (vol !== undefined) out.push({ id: 'volBack', label: 'dr.vol.back', icon: 'undo', apply: (x) => ({ data: { ...x.data, vol: undefined } }) });
  if (legs.some((l) => l.premium !== undefined)) out.push({ id: 'premiumBack', label: 'dr.opt.premiumBack', icon: 'undo', apply: (x) => changeLegs(x, unpriced) });
  return out;
}

const props: OptionSpec[] = [
  { key: 'volBars', label: 'dr.vol.bars', tooltip: 'dr.vol.bars.tip', kind: 'int', min: 10, max: 1000, group: 'dr.inputs' },
  { key: 'rate', label: 'dr.opt.rate', kind: 'number', min: 0, max: 100, step: 0.1, unit: '%', group: 'dr.inputs' },
  { key: 'paid', label: 'dr.opt.dividend', kind: 'number', min: 0, max: 100, step: 0.1, unit: '%', group: 'dr.inputs' },
  { key: 'size', label: 'dr.opt.size', tooltip: 'dr.opt.size.tip', kind: 'number', min: 0, max: 1e6, group: 'dr.inputs' },
  { key: 'targetColor', label: 'dr.opt.win', kind: 'color' },
  { key: 'stopColor', label: 'dr.opt.lose', kind: 'color' },
  { key: 'opacity', label: 'dr.opacity', kind: 'range', min: 0, max: 100 },
  ...lineProps.map((p) => (p.key === 'color' ? { ...p, label: 'dr.opt.evenLine' } : p)),
  { key: 'reach', label: 'dr.opt.reach', tooltip: 'dr.opt.reach.tip', kind: 'number', min: 0.5, max: 6, step: 0.5 },
  { key: 'labels', label: 'dr.pos.labels', kind: 'select', choices: ['full', 'compact', 'none'].map((v) => ({ value: v, label: `dr.pos.labels.${v}` })) },
  { key: 'showPrices', label: 'dr.showPrice', kind: 'bool' },
  { key: 'textColor', label: 'dr.text', kind: 'color', opacity: true, allowEmpty: true },
  { key: 'fontSize', label: 'dr.fontSize', kind: 'fontSize', inline: true },
];

defineTools({
  id: 'option',
  title: 'tool.option',
  icon: 'draw-option',
  group: 'forecast',
  section: 'dr.section.options',
  points: 1,
  mainOnly: true,
  defaults: {
    ...lineDefaults(BLUE, 2),
    targetColor: GREEN,
    stopColor: RED,
    opacity: 60,
    volBars: 20,
    rate: 0,
    paid: 0,
    size: 0,
    reach: 2,
    labels: 'full',
    showPrices: false,
    textColor: '',
    fontSize: 12,
  },
  props,
  reach: () => ({ sides: 460 }),
  complete: ([e], ctx) => [e, { t: expiryAt(ctx, ctx.timeAt(aheadOf(ctx, e.t, 30 * 86_400)), e.t), p: strikeNear(e.p) }],
  capture: (d) => ({ legs: dataOf(d).legs }),
  geometry,
  readout,
  handles,
  moveHandle,
  settle,
  axisPrices: (d, ctx) => {
    const s = styleOf<OptionStyle>(d);
    const m = s.showPrices && ctx ? madeOf(d, ctx) : null;
    return m ? [...m.legs.filter((l) => l.kind !== 'asset').map((l) => ({ price: l.strike, color: l.side === 1 ? s.targetColor : s.stopColor })), ...m.out.even.map((price) => ({ price, color: s.color }))] : [];
  },
  levels: (d, ctx) => {
    const m = madeOf(d, ctx);
    if (!m) return [];
    const strikes = [...new Set(m.legs.filter((l) => l.kind !== 'asset').map((l) => l.strike))];
    return [...m.out.even.map((price) => ({ name: 'dr.opt.level.even', price })), ...strikes.map((price) => ({ name: 'dr.opt.level.strike', price }))];
  },
  stats: (d, ctx) => {
    const m = madeOf(d, ctx);
    return m ? rows(m, ctx) : [];
  },
  menu,
  inputs: optionInputs,
});
