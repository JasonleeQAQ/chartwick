import type { OptionSpec, Values } from '../../ui/options';
import { angle45 } from '../constrain';
import { toPt, type GeoCtx } from '../context';
import type { Pt } from '../geometry';
import { activeLevels, fillLevelDefaults, fillLevelProps, levelColor, levelProps, levelText, makeLevels, tint, type Levels } from '../levels';
import type { Drawing } from '../model';
import { defineTools, strokeOf, styleOf, type PartText, type Style, type Reach, type ToolAction, type ToolDef, type ToolInputs } from '../registry';
import { line, rect, text, type Shape } from '../shapes';
import { alignProps, extendDefaults, extendProps, lineDefaults } from '../style';
import { percent } from '../stats';

export interface FibStyle extends Style {
  trend: boolean;
  levels: Levels;
  levelWidth: number;
  levelDash: Style['dash'];
  oneColor: boolean;
  allColor: string;
  opacity: number;
  reverse: boolean;
  showLevels: 'none' | 'values' | 'percents';
  showPrices: boolean;
  logLevels: boolean;
  texts: boolean;
  textsH: 'left' | 'center' | 'right';
  textsV: 'top' | 'middle' | 'bottom';
}

export const FIB_LEVELS = makeLevels([
  [0, true, '#787b86'],
  [0.236, true, '#f23645'],
  [0.382, true, '#ff9800'],
  [0.5, true, '#4caf50'],
  [0.618, true, '#089981'],
  [0.786, true, '#00bcd4'],
  [1, true, '#787b86'],
  [1.618, true, '#2962ff'],
  [2.618, true, '#f23645'],
  [3.618, true, '#9c27b0'],
  [4.236, true, '#e91e63'],
  [1.272, false, '#ff9800'],
  [1.414, false, '#f23645'],
  [2.272, false, '#ff9800'],
  [2.414, false, '#4caf50'],
  [2, false, '#089981'],
  [3, false, '#00bcd4'],
  [3.272, false, '#787b86'],
  [3.414, false, '#2962ff'],
  [4, false, '#f23645'],
  [4.272, false, '#9c27b0'],
  [4.414, false, '#e91e63'],
  [4.618, false, '#ff9800'],
  [4.764, false, '#089981'],
]);

export const trendLineProps: OptionSpec[] = [
  { key: 'trend', label: 'dr.trendLine', kind: 'bool' },
  { key: 'color', label: 'dr.line', kind: 'color', opacity: true, inline: true },
  { key: 'width', label: 'dr.width', kind: 'lineWidth', inline: true },
  { key: 'dash', label: 'dr.dash', kind: 'lineStyle', inline: true },
];
export const levelLineProps: OptionSpec[] = [
  { key: 'levelWidth', label: 'dr.levelLine', kind: 'lineWidth' },
  { key: 'levelDash', label: 'dr.dash', kind: 'lineStyle', inline: true },
];
export const oneColorProps: OptionSpec[] = [
  { key: 'oneColor', label: 'dr.oneColor', kind: 'bool' },
  { key: 'allColor', label: 'dr.color', kind: 'color', opacity: true, inline: true },
];
export const labelProps: OptionSpec[] = [
  { key: 'showPrices', label: 'dr.showPrices', kind: 'bool' },
  {
    key: 'showLevels',
    label: 'dr.showLevels',
    kind: 'select',
    choices: ['none', 'values', 'percents'].map((v) => ({ value: v, label: `dr.levels.${v}` })),
  },
  { key: 'fontSize', label: 'dr.fontSize', kind: 'fontSize' },
];

export const fibDefaults = (levels: Levels, over: Values = {}): Values => ({
  ...lineDefaults('#787b86', 1, 'dashed'),
  trend: true,
  levels,
  levelWidth: 1,
  levelDash: 'solid',
  oneColor: false,
  allColor: '#2962ff',
  ...fillLevelDefaults(),
  ...extendDefaults,
  reverse: false,
  showLevels: 'values',
  showPrices: true,
  logLevels: false,
  texts: true,
  textsH: 'center',
  textsV: 'top',
  fontSize: 12,
  alignH: 'left',
  alignV: 'middle',
  ...over,
});

const props: OptionSpec[] = [
  ...trendLineProps,
  ...levelLineProps,
  ...levelProps(FIB_LEVELS),
  ...oneColorProps,
  ...fillLevelProps,
  ...extendProps,
  { key: 'reverse', label: 'dr.reverse', kind: 'bool' },
  ...labelProps,
  ...alignProps,
  { key: 'texts', label: 'dr.level.texts', kind: 'bool' },
  { key: 'textsH', label: 'dr.alignH', kind: 'select', inline: true, choices: ['left', 'center', 'right'].map((v) => ({ value: v, label: `dr.align.${v}` })) },
  { key: 'textsV', label: 'dr.alignV', kind: 'select', inline: true, choices: ['top', 'middle', 'bottom'].map((v) => ({ value: v, label: `dr.align.${v}` })) },
  { key: 'logLevels', label: 'dr.logLevels', kind: 'bool', tooltip: 'dr.logLevels.tip' },
];

export const fibLabel = (v: number, price: number | null, s: FibStyle, ctx: GeoCtx): string => {
  const level = s.showLevels === 'percents' ? percent(v) : s.showLevels === 'values' ? levelText(v) : '';
  const p = s.showPrices && price !== null ? ctx.price(price) : '';
  return level && p ? `${level} (${p})` : level || p;
};

/** Price at a level between `zero` (level 0) and `one` (level 1); evenly spaced on a log scale if asked for. */
export function levelPrice(zero: number, one: number, v: number, log: boolean): number {
  return log && zero > 0 && one > 0 ? zero * (one / zero) ** v : zero + (one - zero) * v;
}

/**
 * Which of the rows at these heights get their label: 0 and 1 first, then the others in turn, as long as none
 * lies on another. Seen from afar all of them would be one blot, and writing it took most of the frame.
 */
export function readableRows(rows: ReadonlyArray<{ v: number; y: number }>, size: number): Set<number> {
  const out = new Map<number, number>();
  const rank = (v: number): number => (v === 0 ? 0 : v === 1 ? 1 : 2);
  for (const { v, y } of [...rows].sort((a, b) => rank(a.v) - rank(b.v))) {
    if ([...out.values()].every((other) => Math.abs(other - y) >= size * 0.8)) out.set(v, y);
  }
  return new Set(out.keys());
}

/** What was written at its levels, by their ids. It belongs to the one drawing: a style or a template does not take it along. */
function textsOf(d: Drawing): Record<string, string> {
  const texts = d.data?.texts;
  return texts && typeof texts === 'object' ? Object.fromEntries(Object.entries(texts).filter((x): x is [string, string] => typeof x[1] === 'string')) : {};
}
const MAX_TEXT = 200;
const withTexts = (d: Drawing, change: Record<string, string>): Partial<Drawing> => {
  const texts = Object.fromEntries(Object.entries({ ...textsOf(d), ...change }).flatMap(([id, v]) => (v.trim() ? [[id, v.trim().slice(0, MAX_TEXT)]] : [])));
  return { data: { ...d.data, texts } };
};
/** Its levels in use from the lowest up, with their ids */
const shownLevels = (d: Drawing): Array<{ id: string; v: number }> =>
  Object.entries(styleOf<FibStyle>(d).levels)
    .filter(([, l]) => l.on && Number.isFinite(l.v))
    .map(([id, l]) => ({ id, v: l.v }))
    .sort((a, b) => a.v - b.v);

/** The text of the level that was clicked, on its line or on its label */
function editLevel(d: Drawing, part: string | undefined): PartText | null {
  const v = /^(?:level|text):(-?[\d.e-]+)$/.exec(part ?? '')?.[1];
  const all = shownLevels(d);
  const i = all.findIndex((l) => l.v === Number(v));
  if (v === undefined || i < 0) return null;
  const to = (k: number): string | null => (all[k] ? `text:${all[k].v}` : null);
  return { part: `text:${all[i].v}`, value: textsOf(d)[all[i].id] ?? '', label: 'dr.level.text', apply: (x, value) => withTexts(x, { [all[i].id]: value }), next: to(i + 1), previous: to(i - 1) };
}

function levelInputs(d: Drawing): ToolInputs {
  const levels = shownLevels(d);
  return {
    tab: 'text',
    specs: levels.map(({ id, v }): OptionSpec => ({ key: id, label: levelText(v), kind: 'text', maxLength: MAX_TEXT, placeholder: 'dr.level.text.hint', group: 'dr.level.texts' })),
    values: Object.fromEntries(levels.map(({ id }) => [id, textsOf(d)[id] ?? ''])),
    apply: (x, was, now) => withTexts(x, Object.fromEntries(Object.entries(now).filter(([id, v]) => v !== was[id]).map(([id, v]) => [id, String(v)]))),
  };
}

/** Level lines from x0 to x1 with bands, labels and the texts of a drawing. */
export function levelRows(prices: (v: number) => number, x0: number, x1: number, s: FibStyle, ctx: GeoCtx, d: Drawing): Shape[] {
  const bands: Shape[] = [];
  const rows: Shape[] = [];
  const far = ctx.w + 60;
  const [l, r] = [s.extendL ? Math.min(-60, x0) : x0, s.extendR ? Math.max(far, x1) : x1];
  const all = activeLevels(s.levels).map((lv) => {
    const p = prices(lv.v);
    return { lv, v: lv.v, p, y: ctx.y(p) };
  });
  const written = textsOf(d);
  const texts = s.texts ? new Map(shownLevels(d).flatMap(({ id, v }) => (written[id] ? [[v, written[id]] as const] : []))) : new Map<number, string>();
  const labels = readableRows(all.filter(({ y }) => y > -2 * s.fontSize && y < ctx.h + 2 * s.fontSize), s.fontSize);
  let prev: number | null = null;
  for (const { lv, v, p, y } of all) {
    if (!Number.isFinite(y)) {
      prev = null;
      continue;
    }
    const color = levelColor(lv, { oneColor: s.oneColor, color: s.allColor });
    if (s.fill && prev !== null) bands.push(rect({ x: l, y: prev }, { x: r, y }, { fill: tint(color, s.opacity) }));
    prev = y;
    rows.push(line({ x: l, y }, { x: r, y }, { color, width: s.levelWidth, dash: s.levelDash }, { part: `level:${v}` }));
    const own = texts.get(v);
    if (own) {
      const [a, b] = l < ctx.w && r > 0 ? [Math.max(l, 0), Math.min(r, ctx.w)] : [l, r];
      const x = s.textsH === 'center' ? (a + b) / 2 : s.textsH === 'left' ? a + 4 : b - 4;
      rows.push(text(x, y, own, s.fontSize, color, { h: s.textsH, v: s.textsV === 'top' ? 'bottom' : s.textsV === 'bottom' ? 'top' : 'middle', pad: 2, part: `text:${v}` }));
    }
    const label = labels.has(v) && fibLabel(v, p, s, ctx);
    if (!label) continue;
    // Beside the lines; where they run out of the pane, just inside its edge.
    const inside = s.alignV !== 'middle';
    const seen = l < ctx.w && r > 0;
    const [a, b] = seen ? [Math.max(l, 0), Math.min(r, ctx.w)] : [l, r];
    const at = s.alignH === 'center' ? (a + b) / 2 : s.alignH === 'left' ? a : b;
    const room = s.showPrices ? s.fontSize * 8 : s.fontSize * 3;
    const edge = seen && (s.alignH === 'left' ? l < room : r > ctx.w - room);
    const out = !inside && !edge && s.alignH !== 'center';
    const h = s.alignH === 'center' ? 'center' : (s.alignH === 'left') !== out ? 'left' : 'right';
    rows.push(
      text(at + (h === 'left' ? 4 : h === 'right' ? -4 : 0), y, label, s.fontSize, color, {
        h,
        v: s.alignV === 'top' ? 'bottom' : s.alignV === 'bottom' ? 'top' : 'middle',
        part: `level:${v}`,
      }),
    );
  }
  return [...bands, ...rows];
}

export const reverseAction: ToolAction = {
  id: 'reverse',
  label: 'dr.reverse',
  icon: 'swap',
  apply: (d) => ({ style: { ...d.style, reverse: !styleOf<FibStyle>(d).reverse } }),
};

export const fibMenu = (d: Drawing): ToolAction[] => {
  const s = styleOf<FibStyle>(d);
  const flip = (key: 'showPrices' | 'logLevels', label: string): ToolAction => ({
    id: key,
    label,
    checked: s[key],
    apply: (x) => ({ style: { ...x.style, [key]: !styleOf<FibStyle>(x)[key] } }),
  });
  return [
    { ...reverseAction, checked: s.reverse },
    flip('showPrices', 'dr.showPrices'),
    flip('logLevels', 'dr.logLevels'),
  ];
};

// Levels beyond 0–1 lie outside the anchors' box; only the width is certain.
const reach = (d: Drawing): Reach | null => {
  const s = styleOf<FibStyle>(d);
  return s.extendL || s.extendR ? null : { sides: 220 };
};

const fib = (id: string, points: number, more: Partial<ToolDef> & Pick<ToolDef, 'geometry'>, over: Values = {}): ToolDef => ({
  id,
  title: `tool.${id}`,
  icon: `draw-${id}`,
  group: 'fib',
  section: 'dr.section.fib',
  points,
  defaults: fibDefaults(FIB_LEVELS, over),
  props,
  constrain: angle45,
  reach,
  menu: fibMenu,
  editPart: editLevel,
  inputs: levelInputs,
  ...more,
});

defineTools(
  fib('fib', 2, {
    keys: ['Alt+F'],
    geometry: (d, ctx) => {
      const s = styleOf<FibStyle>(d);
      const [A, B] = d.points;
      if (!B) return [];
      const [a, b] = [toPt(ctx, A), toPt(ctx, B)];
      const [zero, one] = s.reverse ? [A.p, B.p] : [B.p, A.p];
      const out = levelRows((v) => levelPrice(zero, one, v, s.logLevels && ctx.log), Math.min(a.x, b.x), Math.max(a.x, b.x), s, ctx, d);
      if (s.trend) out.push(line(a, b, strokeOf(s), { part: 'trend' }));
      return out;
    },
  }),
  fib('fibext', 3, {
    geometry: (d, ctx) => {
      const s = styleOf<FibStyle>(d);
      const [A, B, C] = d.points;
      if (!B) return [];
      const pts: Pt[] = d.points.map((p) => toPt(ctx, p));
      const stroke = strokeOf(s);
      const out: Shape[] = [];
      if (C) {
        const log = s.logLevels && ctx.log && A.p > 0 && B.p > 0 && C.p > 0;
        const one = log ? (C.p * B.p) / A.p : C.p + B.p - A.p;
        const [zero, top] = s.reverse ? [one, C.p] : [C.p, one];
        out.push(...levelRows((v) => levelPrice(zero, top, v, log), Math.min(pts[1].x, pts[2].x), Math.max(pts[1].x, pts[2].x), s, ctx, d));
      }
      if (s.trend) {
        out.push(line(pts[0], pts[1], stroke, { part: 'trend' }));
        if (C) out.push(line(pts[1], pts[2], stroke, { part: 'trend' }));
      }
      return out;
    },
  }),
);
