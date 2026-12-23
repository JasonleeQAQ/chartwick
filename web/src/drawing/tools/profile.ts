import { drawDeveloping, drawProfile } from '../../chart/profile/draw';
import { rowAt } from '../../chart/profile/draw-tpo';
import { computeProfile, developing, type DevelopingPoint, type Profile } from '../../chart/profile/engine';
import type { Extend, LayerLook } from '../../chart/profile/layer';
import { areaSpec, developingSpecs, levelSpecs, modeSpec, placeSpecs, rowsFrom, rowSpecs, volumeDefaults, volumeLook, volumeLookSpecs } from '../../chart/profile/options';
import { formatVolume } from '../../core/format';
import { t } from '../../core/i18n';
import type { OptionSpec, Values } from '../../ui/options';
import type { GeoCtx, VolumeSource } from '../context';
import type { Drawing } from '../model';
import { defineTools, styleOf, type ToolAction, type ToolDef } from '../registry';
import { line, text, type Shape } from '../shapes';

/** The options of the volume profiles, as a part of the style: some have the names of a drawing's own. */
interface VpStyle {
  vp: Values;
}
const look = (d: Drawing): Values => styleOf<VpStyle>(d).vp;

/** Later than any bar */
const EVER = 1e11;

interface Range {
  /** First and last bar, as far as they are loaded */
  first: number;
  last: number;
  /** Opening times: from the first to before the second */
  from: number;
  to: number;
  left: number;
  right: number;
}

/** What the anchors stand for; null where there are no bars. */
function rangeOf(d: Drawing, ctx: GeoCtx): Range | null {
  const n = ctx.bars.length;
  const at = d.points.map((p) => ctx.index(p.t)).sort((a, b) => a - b);
  const start = at[0];
  const end = d.tool === 'vpfixed' ? at[at.length - 1] : n - 1;
  if (start >= n || end < 0) return null;
  const last = Math.min(end, n - 1);
  const from = start >= 0 ? ctx.timeAt(start) : Math.min(...d.points.map((p) => p.t));
  // Bars made of prices (Renko) can begin at the same time as the one before.
  let next = last + 1;
  while (next < n && ctx.timeAt(next) <= ctx.timeAt(last)) next++;
  const x = (i: number): number => ctx.x(ctx.timeAt(i));
  return {
    first: Math.max(0, start),
    last,
    from,
    to: next < n ? ctx.timeAt(next) : EVER,
    left: (start >= 0 ? x(start) : ctx.x(from)) - ctx.spacing / 2,
    right: x(last) + ctx.spacing / 2,
  };
}

interface Made {
  key: string;
  style: Values;
  profile: Profile | null;
  steps: DevelopingPoint[];
  /** Bar at which a level that goes on to the right ends, by its price */
  ends: Map<number, number | null>;
}

/** The last result per chart and drawing: panning asks for the same numbers sixty times a second. */
const kept = new WeakMap<VolumeSource, Map<string, Made>>();

function profileOf(d: Drawing, ctx: GeoCtx, r: Range): Made {
  const v = look(d);
  const { volume } = ctx;
  const all = volume && (kept.get(volume) ?? new Map<string, Made>());
  if (volume && all) kept.set(volume, all);
  const key = `${r.from}|${r.to}|${ctx.version}|${volume?.version}|${ctx.tick}`;
  const old = all?.get(d.id);
  if (old && old.key === key && old.style === v) return old;
  const bars = volume ? volume.get(d, r.from, r.to) : ctx.bars.slice(r.first, r.last + 1);
  const o = { ...rowsFrom(v, ctx.tick || 0.01)(0, 0), valueArea: Number(v.valueArea) || 70 };
  const every = ctx.bars.length > 1 ? ctx.bars[1].time - ctx.bars[0].time : 0;
  const made: Made = {
    key,
    style: v,
    profile: computeProfile(bars, o),
    steps: v.devPoc === true || v.devVa === true ? developing(bars, o, every) : [],
    ends: new Map(),
  };
  if (all && all.size > 50) all.clear();
  all?.set(d.id, made);
  return made;
}

/** x where a level ends that goes on to the right: the edge, or the first later bar that trades there. */
function endOf(m: Made, price: number, how: Extend, r: Range, ctx: GeoCtx): number {
  if (how === 'none') return r.right;
  let i: number | null | undefined = how === 'right' ? null : m.ends.get(price);
  if (i === undefined) {
    const k = ctx.bars.findIndex((b, j) => j > r.last && b.low <= price && b.high >= price);
    m.ends.set(price, (i = k < 0 ? null : k));
  }
  return Math.max(r.right, i === null ? ctx.w : ctx.x(ctx.timeAt(i)));
}

const LEVELS = ['vah', 'val', 'poc'] as const;

function shapes(d: Drawing, ctx: GeoCtx): Shape[] {
  if (d.tool === 'vpfixed' && d.points.length < 2) return [];
  const r = rangeOf(d, ctx);
  const v = look(d);
  const note = (s: string): Shape[] => {
    const x = r ? Math.max(r.left, 4) : ctx.x(Math.min(...d.points.map((p) => p.t)));
    return [text(x, ctx.y(d.points[0].p), s, 12, ctx.textColor, { h: 'left', v: 'bottom', part: 'note' })];
  };
  if (!r) return ctx.index(d.points[0].t) < 0 ? [] : note(t('dr.noBars'));
  const paint: LayerLook = volumeLook(v, { palette: () => ({ text: ctx.textColor }) });
  const goesOn = paint.extendPoc !== 'none' || paint.extendVa !== 'none';
  // Nothing is counted for what is not in sight.
  if (r.left > ctx.w || (r.right < 0 && !goesOn)) return [];
  const problem = ctx.volume?.problem();
  if (problem) return note(problem);
  const made = profileOf(d, ctx, r);
  const { profile: p } = made;
  const style = paint.volume;
  if (!p || !style) return note(t('dr.noVolume'));

  const fill = Math.max(0.05, Math.min(1, (Number(v.width) || 30) / 100));
  const side = v.side === 'right' ? 'right' : 'left';
  const [top, bottom] = [ctx.y(p.high), ctx.y(p.low)];
  const out: Shape[] = [];
  if (r.right >= 0) {
    out.push({
      k: 'area',
      a: { x: r.left, y: top },
      b: { x: r.right, y: bottom },
      part: 'rows',
      paint: (g) => drawProfile(g.ctx, p, { left: r.left, right: r.right, side, fill, y: ctx.y, height: g.h, hpr: g.hpr, vpr: g.vpr }, style, 'rows'),
      inside: (at) => {
        const row = p.rows[rowAt(p, ctx.p(at.y))];
        const sum = v.mode === 'delta' ? Math.abs(row.up - row.down) : row.up + row.down;
        const w = ((r.right - r.left) * fill * sum) / p.max;
        return side === 'left' ? at.x <= r.left + w + 2 : at.x >= r.right - w - 2;
      },
    });
    if (made.steps.length > 0 && paint.developing) {
      const { developing: lines } = paint;
      out.push({
        k: 'area',
        a: { x: r.left, y: top },
        b: { x: r.right, y: bottom },
        hit: false,
        paint: (g) => drawDeveloping(g.ctx, made.steps, { x: ctx.x, right: r.right, y: ctx.y, hpr: g.hpr, vpr: g.vpr }, lines),
        inside: () => false,
      });
    }
    if (ctx.active) {
      const stroke = { color: ctx.textColor, width: 1, dash: 'dotted' as const };
      for (const x of [r.left, r.right]) out.push(line({ x, y: top }, { x, y: bottom }, stroke, { part: 'edge' }));
    }
  }
  for (const k of LEVELS) {
    const l = style[k];
    if (!l.show) continue;
    const y = ctx.y(p[k]);
    const to = endOf(made, p[k], k === 'poc' ? paint.extendPoc : paint.extendVa, r, ctx);
    out.push(line({ x: r.left, y }, { x: to, y }, { color: l.color, width: l.width, dash: l.style as 'solid' }, { part: k }));
  }
  return out;
}

/** The profile of a drawing wherever it lies, for its numbers. */
function numbers(d: Drawing, ctx: GeoCtx): Profile | null {
  const r = ctx.volume?.problem() ? null : rangeOf(d, ctx);
  return r && profileOf(d, ctx, r).profile;
}

const patch = (d: Drawing, values: Values): Partial<Drawing> => ({ style: { ...d.style, vp: { ...(d.style.vp as Values | undefined), ...values } } });

function menu(d: Drawing): ToolAction[] {
  const v = look(d);
  const choose = (key: string, name: string, values: string[]): ToolAction => ({
    id: key,
    label: name,
    submenu: values.map((x) => ({ id: `${key}.${x}`, label: `profile.${key}.${x}`, checked: v[key] === x, apply: (o) => patch(o, { [key]: x }) })),
  });
  const toggle = (key: string, name: string): ToolAction => ({ id: key, label: name, checked: v[key] === true, apply: (o) => patch(o, { [key]: look(o)[key] !== true }) });
  const extend = (key: string, name: string): ToolAction => ({
    id: key,
    label: name,
    checked: v[key] === 'right',
    apply: (o) => patch(o, { [key]: look(o)[key] === 'right' ? 'none' : 'right' }),
  });
  return [
    choose('mode', 'profile.opt.mode', ['updown', 'total', 'delta']),
    choose('side', 'dr.vp.side', ['left', 'right']),
    {
      id: 'show',
      label: 'profile.menu.show',
      submenu: [
        toggle('pocShow', 'profile.opt.poc'),
        toggle('vaShow', 'profile.opt.va'),
        toggle('devPoc', 'profile.opt.devPoc'),
        toggle('devVa', 'profile.opt.devVa'),
        toggle('numbers', 'profile.opt.numbers'),
      ],
    },
    ...(v.pocShow === true ? [extend('extendPoc', 'dr.vp.extendPoc')] : []),
    ...(v.vaShow === true ? [extend('extendVa', 'dr.vp.extendVa')] : []),
  ];
}

const inVp = (s: OptionSpec, group?: string): OptionSpec => ({
  ...s,
  key: `vp.${s.key}`,
  ...(group ? { group } : {}),
  ...(s.when ? { when: (v: Values) => s.when?.(v.vp as Values) ?? true } : {}),
});

const profile = (id: 'vpfixed' | 'vpanchored', more: Partial<ToolDef>): ToolDef => ({
  id,
  title: `tool.${id}`,
  icon: `draw-${id}`,
  group: 'forecast',
  section: 'dr.section.volume',
  points: 2,
  mainOnly: true,
  defaults: { vp: { ...volumeDefaults, width: 30 } },
  props: [
    ...[...rowSpecs, modeSpec, areaSpec].map((s) => inVp(s, 'dr.inputs')),
    ...[...placeSpecs, ...volumeLookSpecs, ...levelSpecs, ...developingSpecs].map((s) => inVp(s)),
  ],
  geometry: shapes,
  // The ends are times; at which height they were clicked says nothing, and the scale may have moved away from there.
  handles: (d, ctx) => d.points.map((p, i) => ({ id: `p${i}`, x: ctx.x(p.t), y: Math.max(12, Math.min(ctx.h - 12, ctx.y(p.p))), cursor: 'ew-resize' })),
  levels: (d, ctx) => {
    const p = numbers(d, ctx);
    return p ? (['poc', 'vah', 'val'] as const).map((k) => ({ name: `dr.vp.${k}`, price: p[k] })) : [];
  },
  stats: (d, ctx) => {
    const p = numbers(d, ctx);
    if (!p) return [];
    return [
      ...(['poc', 'vah', 'val'] as const).map((k) => `${t(`dr.vp.${k}`)}: ${ctx.price(p[k])}`),
      `${t('dr.vp.volume')}: ${formatVolume(p.total)}`,
      `${t('profile.opt.up')}: ${formatVolume(p.up)}`,
      `${t('profile.opt.down')}: ${formatVolume(p.down)}`,
    ];
  },
  menu,
  ...more,
});

defineTools(profile('vpfixed', { points: 2 }), profile('vpanchored', { points: 1, reanchor: true }));
