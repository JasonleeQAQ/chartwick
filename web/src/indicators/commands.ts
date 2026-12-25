import { comparesOf } from '../chart/compare/manager';
import type { ChartController } from '../chart/controller';
import { argOf, chartOf, charts, type ChartArg } from '../chart/host';
import { INDICATOR, INDICATOR_TOUCH, shaped } from '../chart/menu-shape';
import { MAIN } from '../chart/panes';
import type { IndicatorInstance, IndicatorScale } from '../chart/state';
import { commands, type Command } from '../core/commands';
import { contextMenus, type ContextEntry, type MenuContext, type MenuSection } from '../core/contextmenu';
import { deepEqual } from '../core/equal';
import { shortSymbol } from '../core/format';
import { t } from '../core/i18n';
import { isTouch } from '../ui/dom';
import { toast } from '../ui/toast';
import { catalog } from './catalog';
import { favorites, isUserScript, recent } from './chosen';
import { SETTINGS_PANEL } from './docked-panel';
import * as edits from './edits';
import { indicatorsOf, MOST_INDICATORS, type IndicatorManager } from './manager';
import './later-messages';
import './messages';
import { BARS, type OrderStep } from './order';
import './native/defs';
import { axisChoices, axisName } from '../chart/axes/menu';
import { selectedTarget } from '../chart/target';
import { sameId } from './other-names';
import { isNative } from './native/registry';
import { readVariant } from './variants';
import { isPoint, ON_MAIN, symbolKey, symbolOf } from './sources';
import { templateEntries } from './templates';

interface IndArg {
  id?: string;
  name?: string;
  /** Without an id: the category the dialog opens with */
  category?: string;
  inputs?: Record<string, unknown>;
  to?: string;
  dir?: OrderStep;
  span?: 'up' | 'down' | 'only' | 'all';
  scale?: IndicatorScale;
  axis?: string;
  /** What the new one takes as its source: the key of an indicator, a symbolKey, or ON_MAIN */
  on?: string;
}
type Arg = Partial<IndArg> & ChartArg;
type On = { c: ChartController; m: IndicatorManager; keys: string[]; arg: Arg };

/** The chart and the indicators a command is about: those named, or the selected one. */
function on(raw: unknown): On | null {
  const c = chartOf(raw);
  const m = indicatorsOf(c);
  if (!c || !m) return null;
  const arg = argOf<IndArg>(raw);
  const keys = (arg.ids ?? (m.selection ? [m.selection] : [])).filter((k) => m.get(k));
  return { c, m, keys, arg };
}

/** A command about one or more indicators; off while there is none. */
const about = (
  id: string,
  title: string,
  run: (o: On & { key: string }) => void | Promise<void>,
  more: Partial<Omit<Command, 'when' | 'checked' | 'run'>> & { need?(o: On & { key: string }): boolean; on?(o: On & { key: string }): boolean } = {},
): Command => {
  const { need, on: checked, ...rest } = more;
  const get = (raw: unknown): (On & { key: string }) | null => {
    const o = on(raw);
    return o && o.keys.length > 0 ? { ...o, key: o.keys[0] } : null;
  };
  return {
    id,
    title,
    category: 'indicator',
    // The keys are for the one that is selected, and for a selected drawing before it.
    keysFor: (raw) => ((o) => o !== null && o.keys.length === 1 && o.m.selection === o.key && !commands.enabled('drawing.remove'))(get(raw)),
    ...rest,
    when: (raw) => {
      const o = get(raw);
      return o !== null && (!need || need(o));
    },
    checked: checked && ((raw) => {
      const o = get(raw);
      return o !== null && checked(o);
    }),
    run: (raw) => {
      const o = get(raw);
      if (o) return run(o);
    },
  };
};

/** The limits a choice of the menu stands for, seen from the chart's interval */
const spanOf = (span: IndArg['span'], tf: string): IndicatorInstance['intervals'] =>
  span === 'up' ? { from: tf } : span === 'down' ? { to: tf } : span === 'only' ? { from: tf, to: tf } : undefined;

/** Adds indicators to the other charts of the layout, unless they are there with the same inputs. */
function spread({ c, m }: On, keys: string[]): void {
  let n = 0;
  const addTo = (other: ChartController): void => {
    const to = indicatorsOf(other);
    if (!to || other === c) return;
    let added = false;
    for (const key of keys) {
      const inst = m.get(key);
      if (!inst?.id || to.list().some((i) => sameId(i.id, inst.id) && deepEqual(i.inputs, inst.inputs))) continue;
      const { key: _key, pane: _pane, ...rest } = inst;
      added = edits.add(to, { id: inst.id, name: m.title(key) }, rest) !== null || added;
    }
    if (added) n++;
  };
  // All charts of a layout share one undo stack: one step takes it back everywhere.
  c.undo.group(t('ind.toLayout'), () => charts.all().forEach(addTo));
  toast({ title: t('ind.toLayout.done', { n }), timeout: 2500 });
}

const CLIP = 'chartwick.indicator';
type Clip = { name: string; inst: IndicatorInstance };
let clip: Clip | null = null;

/** The copied indicator; kept in the browser so that other tabs can paste it. */
function readClip(): Clip | null {
  try {
    const raw = localStorage.getItem(CLIP);
    if (raw) clip = JSON.parse(raw) as Clip;
  } catch {
    // Storage is blocked: copying then works inside this tab only.
  }
  return clip?.inst?.id ? clip : null;
}

/** All of an indicator but its name and its place. */
function copyOf(inst: IndicatorInstance): Partial<IndicatorInstance> {
  const { key: _key, id: _id, pane: _pane, ...rest } = inst;
  return rest;
}

/** Waits until an added indicator has values; false when it failed or went away. */
function ready(m: IndicatorManager, key: string): Promise<boolean> {
  return new Promise((resolve) => {
    const look = (): void => {
      if (!m.get(key) || m.problem(key)) done(false);
      else if (m.raw(key)) done(true);
    };
    const off = m.events.on('changed', look);
    const timer = setTimeout(() => done(false), 20_000);
    const done = (ok: boolean): void => {
      off();
      clearTimeout(timer);
      resolve(ok);
    };
    look();
  });
}

const all: Command[] = [
  {
    id: 'indicator.add',
    title: 'ind.add',
    category: 'indicator',
    icon: 'indicators',
    keys: ['/'],
    // The key opens the list for the chart, not one certain indicator or one on another line.
    keysFor: (raw) => ((a) => !a.id && !a.category && (a.on === undefined || a.on === ON_MAIN))(argOf<IndArg>(raw)),
    when: (raw) => on(raw) !== null,
    run: async (raw) => {
      const o = on(raw);
      if (!o) return;
      const { id: wanted, name, on: from, category } = o.arg;
      if (!wanted) {
        (await import('./picker')).openIndicatorPicker(o.c, { on: from, category });
        return;
      }
      const { id, inputs = o.arg.inputs } = readVariant(wanted);
      const other = from !== undefined && from !== ON_MAIN;
      const symbol = other ? symbolOf(from) : null;
      const input = other ? catalog.get(id)?.inputs.find((s) => s.kind === 'source') : undefined;
      const plot = !other ? undefined : symbol !== null ? 0 : o.m.raw(from)?.plots[0]?.index;
      const over: Partial<IndicatorInstance> = inputs ? { inputs } : {};
      if (other && input && plot !== undefined) {
        over.sources = { [input.id]: { key: from, plot } };
        // An average of the RSI belongs beside the RSI, not on the bars.
        const theirs = symbol === null ? undefined : comparesOf(o.c)?.list().find((s) => s.symbol === symbol);
        const pane = symbol === null ? o.m.paneOf(from) : (theirs?.pane ?? MAIN);
        if (catalog.get(id)?.pane === 'overlay') {
          if (pane !== MAIN) over.pane = pane;
          // On the scale of the bars, prices of another height would press them flat.
          if (theirs && theirs.scale !== 'same') over.scale = theirs.scale;
        }
      }
      const key = edits.add(o.m, { id, name: name ?? catalog.get(id)?.name ?? id }, over);
      if (!key) {
        toast({ title: t('ind.full', { n: MOST_INDICATORS }), kind: 'error' });
        return;
      }
      recent.add(wanted);
      if (!isNative(id) && !inputs && (await ready(o.m, key)) && o.m.raw(key)?.inputs.some((s) => s.confirm)) {
        await (await import('./settings')).askInputs(o.c, key);
      }
    },
  },
  about('indicator.settings', 'ind.settings', async ({ c, key }) => (await import('./settings')).openIndicatorSettings(c, key), { icon: 'settings' }),
  about('indicator.visible', 'ind.hide', ({ m, keys, key }) => edits.setVisible(m, keys, !m.get(key)?.visible), { icon: 'eye-off' }),
  about('indicator.remove', 'ind.remove', ({ m, keys }) => edits.remove(m, keys), { icon: 'trash', keys: ['Delete', 'Backspace'] }),
  about('indicator.unselect', 'ind.unselect', ({ m }) => m.select(null), { keys: ['Escape'], hidden: true, need: ({ m, key }) => m.selection === key }),
  about('indicator.move', 'ind.move', ({ m, key, arg }) => edits.moveTo(m, key, arg.to ?? ''), {
    hidden: true,
    need: ({ m, key, arg }) => edits.canMove(m, key, arg.to ?? ''),
  }),
  about('indicator.order', 'ind.order', ({ m, key, arg }) => edits.reorder(m, key, arg.dir ?? 'front'), {
    hidden: true,
    need: ({ m, key, arg }) => edits.canReorder(m, key, arg.dir ?? 'front'),
  }),
  about('indicator.intervals', 'ind.intervals', ({ c, m, key, arg }) => edits.setIntervals(m, key, spanOf(arg.span, c.tf)), {
    hidden: true,
    on: ({ c, m, key, arg }) => deepEqual(m.get(key)?.intervals, spanOf(arg.span, c.tf)),
  }),
  about('indicator.about', 'ind.about', async ({ c, key }) => (await import('./about')).openAbout(c, key), {
    icon: 'info',
    need: ({ m, key }) => Boolean(m.get(key)?.id),
  }),
  about('indicator.favorite', 'ind.favorite.add', ({ m, key }) => favorites.toggle(m.get(key)?.id ?? ''), {
    icon: 'star',
    hidden: true,
    need: ({ m, key }) => Boolean(m.get(key)?.id),
  }),
  about('indicator.toLayout', 'ind.toLayout', (o) => spread(o, o.keys), {
    icon: 'layout',
    need: ({ m, key }) => charts.all().length > 1 && Boolean(m.get(key)?.id),
  }),
  {
    id: 'indicator.allToLayout',
    title: 'ind.allToLayout',
    category: 'indicator',
    icon: 'layout',
    when: (raw) => charts.all().length > 1 && (on(raw)?.m.list().length ?? 0) > 0,
    run: (raw) => {
      const o = on(raw);
      if (o) spread(o, o.m.list().map((i) => i.key));
    },
  },
  {
    id: 'chart.series.order',
    title: 'ind.order',
    category: 'chart',
    hidden: true,
    when: (raw) => {
      const o = on(raw);
      return o !== null && edits.canReorder(o.m, BARS, o.arg.dir ?? 'front');
    },
    run: (raw) => {
      const o = on(raw);
      if (o) edits.reorder(o.m, BARS, o.arg.dir ?? 'front');
    },
  },
  ...([-1, 1] as const).map(
    (dir): Command => ({
      id: dir < 0 ? 'pane.mergeUp' : 'pane.mergeDown',
      title: dir < 0 ? 'ind.merge.up' : 'ind.merge.down',
      category: 'chart',
      icon: 'panes',
      when: (raw) => {
        const o = on(raw);
        return o !== null && (o.arg.pane ?? MAIN) !== MAIN && edits.neighbour(o.m, o.arg.pane as string, dir) !== undefined;
      },
      run: (raw) => {
        const o = on(raw);
        if (o) edits.mergePane(o.m, o.arg.pane ?? MAIN, dir);
      },
    }),
  ),
  about('indicator.scale', 'ind.pinScale', ({ m, key, arg }) => edits.setScale(m, key, arg.scale ?? 'pane', arg.axis), {
    hidden: true,
    on: ({ m, key, arg }) => m.scaleOf(key) === arg.scale && (m.get(key)?.axis ?? '') === (arg.axis ?? ''),
  }),
  about('indicator.points', 'ind.points', async ({ c, key }) => (await import('./settings')).askInputs(c, key, true), {
    icon: 'crosshair',
    need: ({ m, key }) => (m.raw(key)?.inputs ?? []).some(isPoint),
  }),
  about('indicator.reset', 'ind.reset', ({ m, key }) => edits.resetSettings(m, key), {
    icon: 'refresh',
    need: ({ m, key }) => {
      const i = m.get(key);
      return Boolean(i && (i.inputs ?? i.sources ?? i.styles ?? i.tables ?? i.calcTf ?? i.waitClose) !== undefined);
    },
  }),
  about(
    'indicator.copy',
    'ind.copy',
    ({ m, key }) => {
      const inst = m.get(key);
      if (!inst) return;
      clip = { name: m.title(key), inst };
      try {
        localStorage.setItem(CLIP, JSON.stringify(clip));
      } catch {
        // See readClip.
      }
      toast({ title: t('ind.copied', { name: clip.name }), timeout: 2000 });
    },
    { icon: 'copy', need: ({ m, key }) => Boolean(m.get(key)?.id) },
  ),
  about('indicator.clone', 'ind.clone', ({ m, key }) => {
    const inst = m.get(key);
    if (inst) edits.add(m, { id: inst.id, name: m.title(key) }, copyOf(inst));
  }, { icon: 'copy', need: ({ m, key }) => Boolean(m.get(key)?.id) }),
  about('indicator.addOn', 'ind.addOn', async ({ c, key }) => (await import('./picker')).openIndicatorPicker(c, { on: key }), {
    icon: 'indicators',
    need: ({ m, key }) => Boolean(m.get(key)?.id) && !isNative(m.get(key)?.id) && (m.raw(key)?.plots.length ?? 0) > 0,
  }),
  about('indicator.source', 'ind.source', ({ m, key }) => {
    commands.run('pine.open', { id: m.get(key)?.id, name: m.title(key), source: m.source(key) });
  }, { icon: 'code', need: ({ m, key }) => !isNative(m.get(key)?.id) }),
  {
    id: 'indicator.paste',
    title: 'ind.paste',
    category: 'indicator',
    icon: 'paste',
    keys: ['Mod+V'],
    when: (raw) => on(raw) !== null && readClip() !== null,
    run: (raw) => {
      const o = on(raw);
      const from = readClip();
      if (!o || !from) return;
      const here = Object.values(from.inst.sources ?? {}).every((s) => symbolOf(s.key) !== null || o.m.get(s.key));
      edits.add(o.m, { id: from.inst.id, name: from.name }, { ...copyOf(from.inst), ...(here ? {} : { sources: undefined }) });
    },
  },
  {
    id: 'indicator.hideAll',
    title: 'ind.hideAll',
    category: 'indicator',
    icon: 'eye-off',
    when: (raw) => (on(raw)?.m.list().length ?? 0) > 0,
    run: (raw) => {
      const m = on(raw)?.m;
      if (m) edits.setVisible(m, m.list().map((i) => i.key), !m.list().some((i) => i.visible));
    },
  },
  {
    id: 'indicator.removeAll',
    title: 'ind.removeAll',
    category: 'indicator',
    icon: 'trash',
    when: (raw) => (on(raw)?.m.list().length ?? 0) > 0,
    run: (raw) => {
      const m = on(raw)?.m;
      if (m) edits.remove(m, m.list().map((i) => i.key));
    },
  },
  {
    id: 'pane.remove',
    title: 'cmd.pane.remove',
    category: 'chart',
    icon: 'trash',
    when: (raw) => {
      const o = on(raw);
      return o !== null && (o.arg.pane ?? MAIN) !== MAIN && inPane(o).length > 0;
    },
    run: (raw) => {
      const o = on(raw);
      if (o) edits.remove(o.m, inPane(o));
    },
  },
];

const inPane = ({ m, arg }: On): string[] => m.list().map((i) => i.key).filter((k) => m.paneOf(k) === arg.pane);

const cmd = (command: string, arg: unknown, look: object = {}): ContextEntry => ({ command, arg, ...look });

/** The scales of the pane, and one on the other side where there is none yet. The heading says which one it is now. */
function scaleMenu(c: ChartController, m: IndicatorManager, key: string, a: object): ContextEntry {
  const label = (scale: IndicatorScale): string =>
    scale === 'none' ? 'ind.pin.none' : `${scale === 'second' && !c.scales.hasSecond(m.paneOf(key)) ? 'ind.pin.new' : 'scale.second'}.${scale === 'pane' ? c.scales.side() : c.scales.secondSide()}`;
  const axis = m.get(key)?.axis;
  return {
    label: 'ind.pinScale.now',
    vars: { scale: axis ? axisName(axis) : t(label(m.scaleOf(key))) },
    icon: 'scale',
    submenu: [
      ...(['pane', 'second'] as const).map((scale) => cmd('indicator.scale', { ...a, scale }, { label: label(scale) })),
      ...axisChoices(c, m.paneOf(key), axis).map(({ label, ...to }) => cmd('indicator.scale', { ...a, ...to }, { label })),
      cmd('indicator.scale', { ...a, scale: 'none' }, { label: label('none') }),
    ],
  };
}

/** One indicator, from its line on the chart, its legend row or the object list. */
export function indicatorSections(x: MenuContext): ReturnType<Parameters<typeof contextMenus.register>[1]> {
  const c = x.chart;
  const m = indicatorsOf(c);
  const key = x.ids?.[0] ?? '';
  const inst = m?.get(key);
  if (!c || !m || !inst) return [];
  // The menu is about what it was opened on; that is selected, as a click would do.
  if (x.origin !== undefined && m.selection !== key) m.select(key);
  const a = { chart: c, ids: x.ids };
  // A script that is being written has no name yet by which it could be copied, looked up or built on.
  const kept = Boolean(inst.id);
  return [
    {
      id: 'look',
      order: 60,
      items: [
        {
          label: 'ind.order',
          icon: 'layers',
          submenu: (isNative(inst.id) ? (['front', 'back'] as const) : (['front', 'back', 'forward', 'backward'] as const)).map((dir) => cmd('indicator.order', { ...a, dir }, { label: `ind.order.${dir}` })),
        },
        !isNative(inst.id) && {
          label: 'ind.move',
          icon: 'panes',
          submenu: [
            cmd('indicator.move', { ...a, to: 'above' }, { label: 'ind.move.above' }),
            cmd('indicator.move', { ...a, to: 'below' }, { label: 'ind.move.below' }),
            'separator',
            cmd('indicator.move', { ...a, to: 'newAbove' }, { label: 'ind.move.newAbove' }),
            cmd('indicator.move', { ...a, to: 'new' }, { label: 'ind.move.newBelow' }),
          ],
        },
        !isNative(inst.id) && scaleMenu(c, m, key, a),
        {
          label: 'ind.intervals',
          icon: 'clock',
          submenu: (['up', 'down', 'only', 'all'] as const).map((span) => cmd('indicator.intervals', { ...a, span }, { label: `ind.intervals.${span}`, vars: { tf: c.tf } })),
        },
      ],
    },
    {
      id: 'on',
      order: 55,
      items: [
        kept && cmd('indicator.addOn', a),
        { label: 'ind.tpl', icon: 'template', submenu: templateEntries(c) },
      ],
    },
    {
      id: 'copy',
      order: 75,
      items: [
        kept && cmd('indicator.copy', a),
        kept && cmd('indicator.clone', a, { icon: 'plus' }),
        kept && charts.all().length > 1 && cmd('indicator.toLayout', a),
        kept && !isNative(inst.id) && cmd('indicator.favorite', a, favorites.has(inst.id) ? { label: 'ind.favorite.drop' } : {}),
      ],
    },
    {
      id: 'about',
      order: 80,
      items: isNative(inst.id) ? [] : [kept && cmd('indicator.about', a), cmd('indicator.source', a, { label: isUserScript(inst.id) ? 'ind.edit' : 'ind.source' })],
    },
    {
      id: 'remove',
      order: 90,
      items: [cmd('indicator.visible', a, inst.visible ? {} : { label: 'ind.show', icon: 'eye' }), cmd('indicator.remove', a, { danger: true })],
    },
    { id: 'settings', order: 100, items: [commands.enabled('indicator.points', a) && cmd('indicator.points', a), commands.enabled('indicator.reset', a) && cmd('indicator.reset', a), x.data !== SETTINGS_PANEL && cmd('indicator.settings', a, { label: 'menu.settings' })] },
  ];
}

const pasteSection = (x: MenuContext): MenuSection => {
  const from = readClip();
  return { id: 'clipboard', order: 40, items: [from && cmd('indicator.paste', { chart: x.chart }, { label: 'ind.pasteNamed', vars: { name: from.name } })] };
};

export function registerIndicators(): () => void {
  const off = [
    commands.register(all),
    contextMenus.register(['indicator', 'legend.indicator'], indicatorSections),
    ...(['indicator', 'legend.indicator'] as const).map((target) => contextMenus.shape(target, (l) => shaped(isTouch() ? INDICATOR_TOUCH : INDICATOR, l))),
    selectedTarget((c) => {
      const m = indicatorsOf(c);
      const key = m?.selection;
      return m && key ? { target: 'indicator', chart: c, pane: m.paneOf(key), ids: [key], title: m.label(key) } : null;
    }),
    contextMenus.register('chart.empty', (x) => {
      const a = { chart: x.chart };
      const list = indicatorsOf(x.chart)?.list() ?? [];
      return [
        pasteSection(x),
        { id: 'objects', order: 50, items: [cmd('indicator.add', a), { label: 'ind.tpl', icon: 'template', submenu: templateEntries(x.chart) }, list.length > 0 && charts.all().length > 1 && cmd('indicator.allToLayout', a)] },
        {
          id: 'remove',
          order: 90,
          items: list.length > 0
            ? [
                cmd('indicator.hideAll', a, list.some((i) => i.visible) ? {} : { label: 'ind.showAll', icon: 'eye' }),
                cmd('indicator.removeAll', a, { label: 'ind.removeCount', vars: { n: list.length }, danger: true }),
              ]
            : [],
        },
      ];
    }),
    contextMenus.register('chart.series', (x) => [pasteSection(x), { id: 'objects', order: 50, items: [cmd('indicator.add', { chart: x.chart, on: ON_MAIN }, { label: 'ind.addOn.named', vars: { name: shortSymbol(x.chart?.symbol ?? '') } })] }]),
    contextMenus.register('compare', (x) => {
      const s = comparesOf(x.chart)?.get(x.ids?.[0] ?? '');
      return [{ id: 'objects', order: 50, items: [s && cmd('indicator.add', { chart: x.chart, on: symbolKey(s.symbol) }, { label: 'ind.addOn.named', vars: { name: shortSymbol(s.symbol) } })] }];
    }),
    // The empty part of the object tree; a row has the menu of its object.
    contextMenus.register('objectTree.item', (x) => {
      if (x.data) return [];
      const a = { chart: x.chart };
      const n = indicatorsOf(x.chart)?.list().length ?? 0;
      return [
        { id: 'objects', order: 50, items: [cmd('indicator.add', a), cmd('compare.add', a), { label: 'ind.tpl', icon: 'template', submenu: templateEntries(x.chart) }] },
        { id: 'remove', order: 90, items: n > 0 ? [cmd('indicator.removeAll', a, { label: 'ind.removeCount', vars: { n }, danger: true })] : [] },
      ];
    }),
    contextMenus.register('chart.pane', (x) => [
      {
        id: 'pane',
        order: 70,
        items: [-1, 1].map((d) => cmd(d < 0 ? 'pane.mergeUp' : 'pane.mergeDown', { chart: x.chart, pane: x.pane })),
      },
      { id: 'remove', order: 90, items: [cmd('pane.remove', { chart: x.chart, pane: x.pane }, { danger: true })] },
    ]),
  ];
  return () => off.forEach((f) => f());
}
