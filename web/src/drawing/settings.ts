import { MAIN } from '../chart/panes';
import { commands } from '../core/commands';
import { deepDiff, deepEqual, deepMerge } from '../core/equal';
import { t } from '../core/i18n';
import { settingsDialog, type SettingsTab } from '../ui/dialog';
import { h } from '../ui/dom';
import { icon } from '../ui/icons';
import { commandItem, compactItems, openMenu, type MenuItem } from '../ui/menu';
import type { OptionSpec, Values } from '../ui/options';
import { books } from './book';
import type { GeoCtx } from './context';
import { moveBy } from './edit';
import type { DrawingManager } from './manager';
import { UNITS, type Drawing, type IntervalVisibility } from './model';
import { styleDiff, styleOf, tool } from './registry';
import { TEXT_KEYS } from './style';
import { rememberStyle, templates, userDefault } from './templates';

interface Point {
  price?: number;
  bar?: number;
  x?: number;
  y?: number;
}

/** What the dialog edits; the option keys are paths into this. */
interface Model extends Values {
  style: Values;
  text: string;
  /** What belongs to this one drawing, as its tool names it */
  own: Values;
  points: Record<string, Point>;
  shift: { add: number; times: number; bars: number };
  vis: Record<string, { on: boolean; min: number; max: number }>;
}

const MOST_POINTS = 20;

/** The tools' options describe the style; here the style is one part of the whole. */
const within = (part: 'style' | 'own') => (s: OptionSpec): OptionSpec => ({
  ...s,
  key: `${part}.${s.key}`,
  when: s.when && ((v) => s.when?.(v[part] as Values) ?? true),
  disabled: s.disabled && ((v) => s.disabled?.(v[part] as Values) ?? false),
});
const inside = within('style');

const shared = (list: Drawing[]): OptionSpec[] =>
  (tool(list[0].tool)?.props ?? []).filter((p) => list.every((d) => tool(d.tool)?.props.some((q) => q.key === p.key && q.kind === p.kind)));

function pointSpecs(d: Drawing, m: DrawingManager): OptionSpec[] {
  const def = tool(d.tool);
  if (!def || def.points === 'freehand' || d.points.length > MOST_POINTS) return [];
  return d.points.flatMap((_, i): OptionSpec[] => {
    const group = d.points.length > 1 ? t('dr.point', { n: i + 1 }) : '';
    return def.screen
      ? [
          { key: `points.p${i}.x`, label: 'dr.point.x', kind: 'number', min: 0, max: 100, step: 0.1, group },
          { key: `points.p${i}.y`, label: 'dr.point.y', kind: 'number', min: 0, max: 100, step: 0.1, group },
        ]
      : [
          { key: `points.p${i}.price`, label: 'dr.point.price', kind: 'number', step: d.pane === MAIN ? m.c.tick() : undefined, group },
          { key: `points.p${i}.bar`, label: 'dr.point.bar', kind: 'int', group },
        ];
  });
}

const visSpecs = (): OptionSpec[] =>
  UNITS.flatMap(({ unit, max }): OptionSpec[] => {
    const off = (v: Values): boolean => !(v as Model).vis[unit].on;
    return [
      { key: `vis.${unit}.on`, label: `dr.unit.${{ s: 'seconds', m: 'minutes', h: 'hours', D: 'days', W: 'weeks', M: 'months' }[unit]}`, kind: 'bool' },
      { key: `vis.${unit}.min`, label: 'dr.from', kind: 'int', min: 1, max, inline: true, disabled: off },
      { key: `vis.${unit}.max`, label: 'dr.to', kind: 'int', min: 1, max, inline: true, disabled: off },
    ];
  });

const fullVis = (): Model['vis'] => Object.fromEntries(UNITS.map(({ unit, max }) => [unit, { on: true, min: 1, max }]));

function readVis(v: IntervalVisibility | undefined): Model['vis'] {
  return { ...fullVis(), ...structuredClone(v ?? {}) };
}

function writeVis(v: Model['vis']): IntervalVisibility | undefined {
  const full = fullVis();
  const out = Object.fromEntries(Object.entries(v).filter(([u, r]) => !deepEqual(r, full[u])));
  return Object.keys(out).length > 0 ? out : undefined;
}

const readPoints = (d: Drawing, ctx: GeoCtx): Model['points'] =>
  Object.fromEntries(
    d.points.slice(0, MOST_POINTS).map((a, i): [string, Point] => [
      `p${i}`,
      tool(d.tool)?.screen ? { x: Math.round(a.t * 1000) / 10, y: Math.round(a.p * 1000) / 10 } : { price: a.p, bar: ctx.index(a.t) },
    ]),
  );

/** Style, text, coordinates and visibility of one drawing, or what several have in common. */
export function openDrawingSettings(m: DrawingManager, ids: readonly string[], tab?: string): void {
  const list = m.many(ids);
  const first = list[0];
  const def = first && tool(first.tool);
  const ctx = first && m.context(first.pane);
  if (!def || !ctx) return;
  const one = list.length === 1;
  const same = list.every((d) => d.tool === first.tool);
  const props = shared(list);
  const isText = (p: OptionSpec): boolean => TEXT_KEYS.has(p.key);
  const inputs = props.filter((p) => p.group === 'dr.inputs').map((p) => inside({ ...p, group: undefined }));
  const style = props.filter((p) => !isText(p) && p.group !== 'dr.inputs').map(inside);
  const text = props.filter(isText).map(inside);
  const writes = one && Boolean(def.text);
  const own = one ? def.inputs?.(first, ctx) : undefined;

  const initial: Model = {
    style: styleOf<Values>(first),
    text: first.text ?? '',
    own: own?.values ?? {},
    points: one ? readPoints(first, ctx) : {},
    shift: { add: 0, times: 1, bars: 0 },
    vis: readVis(first.visibility),
  };

  const shiftSpecs: OptionSpec[] = [
    { key: 'shift.add', label: 'dr.shift.add', kind: 'number', group: 'dr.shift.price' },
    { key: 'shift.times', label: 'dr.shift.times', kind: 'number', min: 0.000001, group: 'dr.shift.price' },
    { key: 'shift.bars', label: 'dr.shift.bars', kind: 'int', group: 'dr.tab.shift' },
  ];
  const tabs: SettingsTab[] = [
    { id: 'inputs', title: 'dr.tab.inputs', icon: 'settings', specs: own && !own.tab ? [...own.specs.map(within('own')), ...inputs.map((p) => ({ ...p, group: 'dr.inputs.more' }))] : inputs },
    { id: 'style', title: 'dr.tab.style', icon: 'pencil', specs: style },
    { id: 'text', title: 'dr.tab.text', icon: 'text-color', specs: [...(writes ? [{ key: 'text', label: 'dr.text', kind: 'textarea', rows: 4, placeholder: 'dr.text.hint' } as OptionSpec] : []), ...text, ...(own?.tab ? own.specs.map(within('own')) : [])] },
    { id: 'points', title: 'dr.tab.points', icon: 'crosshair', specs: one ? pointSpecs(first, m) : [] },
    { id: 'shift', title: 'dr.tab.shift', icon: 'scale', specs: one ? [] : shiftSpecs },
    { id: 'visibility', title: 'dr.tab.visibility', icon: 'eye', specs: visSpecs() },
  ].filter((x) => x.specs.length > 0);

  /** The drawing with everything that was changed in the dialog; the rest stays its own. */
  const applied = (d: Drawing, v: Model): Drawing => {
    let next = d;
    const changes = deepDiff(initial.style, v.style);
    if (changes) next = { ...next, style: styleDiff(d.tool, deepMerge(styleOf<Values>(d), changes)) };
    if (writes && v.text !== initial.text) next = { ...next, text: v.text };
    if (!deepEqual(v.vis, initial.vis)) next = { ...next, visibility: writeVis(v.vis) };
    if (one && !deepEqual(v.points, initial.points)) {
      const points = d.points.map((a, i) => {
        const [now, was] = [v.points[`p${i}`], initial.points[`p${i}`]];
        if (!now || deepEqual(now, was)) return a;
        if (def.screen) return { t: (now.x ?? 0) / 100, p: (now.y ?? 0) / 100 };
        return { t: now.bar === was.bar ? a.t : ctx.timeAt(now.bar ?? 0), p: now.price ?? a.p };
      });
      next = def.settle?.({ ...next, points }, ctx, false) ?? { ...next, points };
    }
    if (own && !deepEqual(v.own, initial.own)) next = { ...next, ...own.apply(next, initial.own, v.own, ctx) };
    const { add, times, bars } = v.shift;
    if ((add || times !== 1 || bars) && !tool(d.tool)?.screen) {
      const own = m.context(d.pane) ?? ctx;
      const moved = moveBy(next, bars, 0, own);
      const round = d.pane === MAIN ? (p: number): number => m.c.roundToTick(p) : (p: number): number => p;
      next = { ...moved, points: moved.points.map((a) => ({ t: a.t, p: add || times !== 1 ? round(a.p * times + add) : a.p })) };
    }
    return next;
  };

  const docs = new Set(list.map((d) => m.docOf(d)));
  const drop = (): void => docs.forEach((doc) => books.drop(doc));
  const arg = { chart: m.c, ids: ids.slice() };
  const dlg = settingsDialog({
    title: one ? m.nameOf(first) : t('dr.selected', { n: list.length }),
    className: 'drawing-settings',
    tabs,
    tab: tab ?? tabs[0].id,
    values: initial,
    ...(own?.note ? { note: () => own.note } : {}),
    defaults: { ...initial, style: same ? deepMerge(def.defaults, userDefault(first.tool)) : initial.style, vis: fullVis(), shift: { add: 0, times: 1, bars: 0 } },
    footerExtra: same
      ? h(
          'button',
          {
            type: 'button',
            class: 'btn',
            data: { bar: 'template' },
            on: {
              click: (ev) => {
                // A template replaces the whole style, so the dialog starts anew with it.
                const again = (id: string, more: object = {}): void => {
                  dlg.close();
                  commands.run(`drawing.${id}`, { ...arg, ...more });
                  openDrawingSettings(m, ids);
                };
                openMenu(
                  ev.currentTarget as HTMLElement,
                  compactItems([
                    ...templates.of(first.tool).map((d): MenuItem => ({ label: d.data.name, run: () => again('template.apply', { template: d.id }) })),
                    'separator',
                    { label: 'dr.template.reset', icon: 'refresh', run: () => again('template.reset') },
                    commandItem('drawing.template.saveDefault', { arg }),
                    commandItem('drawing.template.save', { arg }),
                  ]),
                );
              },
            },
          },
          icon('template'),
          t('dr.template'),
        )
      : null,
    onChange: (v) => {
      if (deepEqual(v, initial)) return drop();
      const next = list.map((d) => applied(d, v as Model));
      docs.forEach((doc) => books.preview(doc, next.filter((d) => m.docOf(d) === doc)));
    },
    onOk: (v) => {
      drop();
      m.update(ids, 'dr.do.settings', (d) => {
        const next = applied(d, v as Model);
        return deepEqual(next, d) ? null : next;
      });
      const now = m.many(ids);
      if (now.some((d, i) => !deepEqual(d.style, list[i]?.style))) now.forEach(rememberStyle);
    },
  });
}
