import { withAlpha } from '../../ui/color';
import type { OptionSpec, Values } from '../../ui/options';
import { t } from '../../core/i18n';
import { formatPrice } from '../../core/format';
import { lacking, toPt, type GeoCtx } from '../context';
import type { Pt } from '../geometry';
import type { Anchor, Drawing } from '../model';
import { defineTools, styleOf, type Handle, type Style, type ToolDef } from '../registry';
import { inPane, line, rect, text, type Shape } from '../shapes';
import { percent } from '../stats';
import { GREEN, RED, textDefaults } from '../style';

export interface PositionStyle extends Style {
  targetColor: string;
  stopColor: string;
  opacity: number;
  account: number;
  riskMode: 'percent' | 'cash';
  risk: number;
  lot: number;
  leverage: number;
  /** Decimals of the quantity, rounded down; '' = as many as it takes to read it */
  precision: string;
  labels: 'full' | 'compact' | 'none';
  showPrices: boolean;
}

export interface PositionFacts {
  entry: number;
  target: number;
  stop: number;
  /** Units per lot times lots */
  quantity: number;
  riskCash: number;
  profit: number;
  loss: number;
  ratio: number;
}

/** Anchors: entry, target (its time is the right edge), stop. `point`: what one point of price of a contract is worth. */
export function positionFacts(d: Drawing, s = styleOf<PositionStyle>(d), point = 1): PositionFacts {
  const [entry, target, stop] = d.points.map((p) => p.p);
  const lot = s.lot * point;
  const perUnit = Math.abs(entry - stop) * lot;
  const wanted = s.riskMode === 'percent' ? (s.account * s.risk) / 100 : s.risk;
  // Never more than the account can carry with its leverage.
  const most = entry > 0 ? (s.account * Math.max(1, s.leverage)) / (entry * lot) : Infinity;
  const quantity = roundDown(perUnit > 0 ? Math.min(wanted / perUnit, most) : 0, s.precision);
  const units = quantity * lot;
  return {
    entry,
    target,
    stop,
    quantity,
    riskCash: units * Math.abs(entry - stop),
    profit: units * Math.abs(target - entry),
    loss: units * Math.abs(entry - stop),
    ratio: entry === stop ? 0 : Math.abs(target - entry) / Math.abs(entry - stop),
  };
}

function roundDown(v: number, digits: string | undefined): number {
  if (!digits) return v;
  const k = 10 ** Number(digits);
  // 0.3 is 2.9999999999999996 tenths.
  return Math.floor(v * k + 1e-9) / k;
}

export interface PositionState {
  kind: 'waiting' | 'open' | 'target' | 'stop';
  /** Bar where the entry price was reached, and where the position ended (or the last one); without an entry only the last price */
  from?: number;
  to?: number;
  price?: number;
}

/** What the bars since the entry did: the entry must be touched first; a bar that reaches both ends counts as stopped. */
export function positionState(d: Drawing, ctx: GeoCtx): PositionState {
  const [E, T, S] = d.points;
  const long = T.p > E.p;
  // What happened in bars that are not loaded is not known.
  if (lacking(ctx, E.t)) return { kind: 'waiting' };
  const end = Math.min(ctx.bars.length - 1, ctx.index(T.t));
  let from = -1;
  for (let i = Math.max(0, ctx.index(E.t)); i <= end; i++) {
    const b = ctx.bars[i];
    if (from < 0) {
      if (b.low > E.p || b.high < E.p) continue;
      from = i;
      continue;
    }
    if (long ? b.low <= S.p : b.high >= S.p) return { kind: 'stop', from, to: i, price: S.p };
    if (long ? b.high >= T.p : b.low <= T.p) return { kind: 'target', from, to: i, price: T.p };
  }
  const price = ctx.bars[end]?.close;
  return from < 0 ? { kind: 'waiting', price } : { kind: 'open', from, to: end, price };
}

const money = (v: number): string => formatPrice(v, 2);
const quantityText = (q: number, digits?: string): string => (digits ? q.toFixed(Number(digits)) : q >= 100 ? String(Math.floor(q)) : String(Number(q.toPrecision(3))));

function rows(d: Drawing, ctx: GeoCtx, s: PositionStyle, state: PositionState): { target: string; middle: string; stop: string } {
  const point = ctx.market?.point ?? 1;
  const f = positionFacts(d, s, point);
  const long = f.target > f.entry;
  const side = (price: number): string => {
    const diff = Math.abs(price - f.entry);
    return `${ctx.price(diff)} (${percent(f.entry ? diff / Math.abs(f.entry) : NaN)}) ${ctx.tick > 0 ? Math.round(diff / ctx.tick) : ''}`.trim();
  };
  const closed = state.kind === 'target' || state.kind === 'stop';
  const pnl = state.price === undefined ? null : (state.price - f.entry) * (long ? 1 : -1) * f.quantity * s.lot * point;
  const pnlText = pnl === null ? '' : t(closed ? 'dr.pos.closed' : 'dr.pos.open', { v: `${pnl < 0 ? '−' : ''}${money(Math.abs(pnl))}` });
  const ratio = t('dr.pos.ratio', { v: f.ratio.toFixed(2) });
  if (s.labels === 'compact') {
    return { target: side(f.target), middle: [pnlText, f.ratio.toFixed(2)].filter(Boolean).join(' · '), stop: side(f.stop) };
  }
  return {
    target: t('dr.pos.target', { v: side(f.target), amount: money(s.account + f.profit) }),
    middle: `${[pnlText, t('dr.pos.qty', { v: quantityText(f.quantity, s.precision) })].filter(Boolean).join(', ')}\n${ratio}`,
    stop: t('dr.pos.stop', { v: side(f.stop), amount: money(s.account - f.loss) }),
  };
}

function geometry(d: Drawing, ctx: GeoCtx): Shape[] {
  const s = styleOf<PositionStyle>(d);
  if (d.points.length < 3) return [];
  const [e, tp, sl] = d.points.map((p) => toPt(ctx, p));
  const right = tp.x;
  const state = positionState(d, ctx);
  const soft = (c: string, k = 1): string => withAlpha(c, Math.min(1, (s.opacity / 100) * k));
  const out: Shape[] = [
    rect({ x: e.x, y: e.y }, { x: right, y: tp.y }, { fill: soft(s.targetColor), part: 'target' }),
    rect({ x: e.x, y: e.y }, { x: right, y: sl.y }, { fill: soft(s.stopColor), part: 'stop' }),
  ];
  if (state.from !== undefined && state.to !== undefined && state.price !== undefined && state.to > state.from) {
    const [x0, x1, y] = [ctx.x(ctx.timeAt(state.from)), ctx.x(ctx.timeAt(state.to)), ctx.y(state.price)];
    const gain = y === e.y || (y < e.y) === tp.y < e.y;
    out.push(
      rect({ x: x0, y: e.y }, { x: x1, y }, { fill: soft(gain ? s.targetColor : s.stopColor, 1.2), hit: false }),
      line({ x: x0, y: e.y }, { x: x1, y }, { color: s.color, width: 1, dash: 'dashed' }, { hit: false }),
    );
  }
  out.push(
    line({ x: e.x, y: e.y }, { x: right, y: e.y }, { color: s.color, width: s.width }),
    line({ x: e.x, y: tp.y }, { x: right, y: tp.y }, { color: s.targetColor, width: 1 }, { part: 'target' }),
    line({ x: e.x, y: sl.y }, { x: right, y: sl.y }, { color: s.stopColor, width: 1 }, { part: 'stop' }),
  );
  if (s.labels === 'none' && !ctx.active) return out;
  const label = rows(d, ctx, s, state);
  const x = (e.x + right) / 2;
  const up = tp.y < e.y;
  const tag = (y: number, value: string, bg: string, above: boolean): Shape =>
    inPane(text(x, y + (above ? -6 : 6), value, s.fontSize, s.textColor || '#ffffff', { h: 'center', v: above ? 'bottom' : 'top', align: 'center', bg, pad: 5, radius: 4, part: 'stats' }), e.x, right, ctx);
  const lossNow = state.price !== undefined && (state.price > d.points[0].p) !== up && state.price !== d.points[0].p;
  out.push(tag(tp.y, label.target, s.targetColor, up), tag(sl.y, label.stop, s.stopColor, !up));
  if (label.middle) out.push(tag(e.y, label.middle, lossNow ? s.stopColor : s.targetColor, !up));
  return out;
}

const props: OptionSpec[] = [
  { key: 'account', label: 'dr.pos.account', kind: 'number', min: 0, group: 'dr.inputs' },
  { key: 'risk', label: 'dr.pos.risk', kind: 'number', min: 0 },
  {
    key: 'riskMode',
    label: 'dr.pos.riskMode',
    kind: 'select',
    inline: true,
    choices: [
      { value: 'percent', label: '%' },
      { value: 'cash', label: 'dr.pos.cash' },
    ],
  },
  { key: 'lot', label: 'dr.pos.lot', kind: 'number', min: 0.00000001 },
  { key: 'leverage', label: 'dr.pos.leverage', kind: 'number', min: 1, max: 1000 },
  { key: 'precision', label: 'dr.pos.precision', kind: 'select', choices: ['', '0', '1', '2', '3', '4', '6', '8'].map((v) => ({ value: v, label: v || 'dr.pos.precision.auto' })) },
  { key: 'color', label: 'dr.line', kind: 'color', opacity: true, group: 'dr.look' },
  { key: 'width', label: 'dr.width', kind: 'lineWidth', inline: true },
  { key: 'targetColor', label: 'dr.pos.targetColor', kind: 'color' },
  { key: 'stopColor', label: 'dr.pos.stopColor', kind: 'color' },
  { key: 'opacity', label: 'dr.opacity', kind: 'range', min: 0, max: 100 },
  {
    key: 'labels',
    label: 'dr.pos.labels',
    kind: 'select',
    choices: ['full', 'compact', 'none'].map((v) => ({ value: v, label: `dr.pos.labels.${v}` })),
  },
  { key: 'showPrices', label: 'dr.showPrice', kind: 'bool' },
  { key: 'textColor', label: 'dr.text', kind: 'color' },
  { key: 'fontSize', label: 'dr.fontSize', kind: 'fontSize', inline: true },
];

/** The same plan for the other direction: target and stop mirrored at the entry. */
export const reversePosition = (d: Drawing): Partial<Drawing> => {
  const [e, tp, sl] = d.points;
  const flip = (p: Anchor): Anchor => ({ t: p.t, p: 2 * e.p - p.p });
  return { tool: d.tool === 'long' ? 'short' : 'long', points: [e, flip(tp), flip(sl)] };
};

const position = (id: 'long' | 'short', defaults: Values = {}): ToolDef => {
  const up = id === 'long' ? 1 : -1;
  /** Keeps target and stop on their sides of the entry. */
  const guard = (pts: Anchor[], ctx: GeoCtx): Anchor[] => {
    const gap = ctx.tick || Math.abs(pts[0].p) * 1e-6;
    const [e, tp, sl] = pts;
    return [
      e,
      { t: tp.t, p: up > 0 ? Math.max(tp.p, e.p + gap) : Math.min(tp.p, e.p - gap) },
      { t: tp.t, p: up > 0 ? Math.min(sl.p, e.p - gap) : Math.max(sl.p, e.p + gap) },
    ];
  };
  return {
    id,
    title: `tool.${id}`,
    icon: `draw-${id}`,
    group: 'forecast',
    section: 'dr.section.positions',
    points: 1,
    defaults: {
      color: '#787b86',
      width: 1,
      targetColor: GREEN,
      stopColor: RED,
      opacity: 20,
      account: 10_000,
      riskMode: 'percent',
      risk: 1,
      lot: 1,
      leverage: 1,
      precision: '',
      labels: 'full',
      showPrices: false,
      ...textDefaults({ fontSize: 12, textColor: '#ffffff' }),
      ...defaults,
    },
    props,
    reach: () => 260,
    complete: ([e], ctx) => {
      const y = ctx.y(e.p);
      const end = ctx.timeAt(ctx.index(e.t) + Math.max(8, Math.round((ctx.w * 0.2) / ctx.spacing)));
      const step = ctx.h * 0.12;
      return guard([e, { t: end, p: ctx.p(y - up * step * 1.6) }, { t: end, p: ctx.p(y + up * step) }], ctx);
    },
    geometry,
    handles: (d, ctx): Handle[] => {
      const [e, tp, sl] = d.points.map((p) => toPt(ctx, p));
      if (!sl) return [{ id: 'entry', ...e }];
      return [
        { id: 'entry', x: e.x, y: e.y },
        { id: 'target', x: e.x, y: tp.y, square: true, cursor: 'ns-resize' },
        { id: 'stop', x: e.x, y: sl.y, square: true, cursor: 'ns-resize' },
        { id: 'end', x: tp.x, y: e.y, square: true, cursor: 'ew-resize' },
      ];
    },
    moveHandle: (d, handle, to: Pt, ctx) => {
      const [e, tp, sl] = d.points;
      const at = { t: ctx.t(to.x), p: ctx.p(to.y) };
      const later = (time: number, than: number): number => Math.max(time, ctx.timeAt(ctx.index(than) + 1));
      if (handle === 'target') return { points: guard([e, { t: tp.t, p: at.p }, sl], ctx) };
      if (handle === 'stop') return { points: guard([e, tp, { t: sl.t, p: at.p }], ctx) };
      if (handle === 'end') {
        const end = later(at.t, e.t);
        return { points: [e, { t: end, p: tp.p }, { t: end, p: sl.p }] };
      }
      // The entry moves inside the plan; target and stop stay where they are.
      const [low, high] = up > 0 ? [sl.p, tp.p] : [tp.p, sl.p];
      const p = Math.max(low + ctx.tick, Math.min(high - ctx.tick, at.p));
      const time = Math.min(at.t, ctx.timeAt(ctx.index(tp.t) - 1));
      return { points: [{ t: time, p }, tp, sl] };
    },
    axisPrices: (d) => {
      const s = styleOf<PositionStyle>(d);
      return s.showPrices && d.points.length > 2
        ? [
            { price: d.points[0].p, color: s.color },
            { price: d.points[1].p, color: s.targetColor },
            { price: d.points[2].p, color: s.stopColor },
          ]
        : [];
    },
    levels: (d) => ['entry', 'target', 'stop'].flatMap((k, i) => (d.points[i] ? [{ name: `dr.pos.level.${k}`, price: d.points[i].p }] : [])),
    stats: (d, ctx) => {
      const r = rows(d, ctx, { ...styleOf<PositionStyle>(d), labels: 'full' }, positionState(d, ctx));
      return [r.target, ...r.middle.split('\n'), r.stop];
    },
    menu: () => [{ id: 'reversePosition', label: 'dr.pos.reverse', icon: 'swap', apply: reversePosition }],
  };
};

defineTools(position('long'), position('short'));
