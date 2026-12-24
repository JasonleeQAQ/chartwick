import { commands, type Command } from '../../core/commands';
import { contextMenus, type ContextEntry, type MenuContext, type MenuSection } from '../../core/contextmenu';
import { shortSymbol } from '../../core/format';
import { t } from '../../core/i18n';
import { intervalSeconds } from '../../core/time';
import { objectTree } from '../../panels/objecttree/tree';
import { panelEntry } from '../../panels/registry';
import { addToMenu } from '../../panels/watchlist/menus';
import { toast } from '../../ui/toast';
import type { ChartController } from '../controller';
import { indicatorsOf } from '../../indicators/manager';
import { argOf, chartOf, charts, type ChartArg } from '../host';
import { editSettings } from '../edit';
import { MAIN } from '../panes';
import type { CompareLook, CompareScale, CompareState } from '../state';
import { MOST_COMPARES } from '../vet';
import { axisChoices } from '../axes/menu';
import { comparesOf, sparse, type AddCompare, type ComparePlugin, type FullCompare } from './manager';
import './messages';

type Dir = 'front' | 'back' | 'forward' | 'backward';
type When = 'all' | 'above' | 'below' | 'only';
type Arg = Partial<AddCompare & { type: CompareLook; to: string; scale: CompareScale; axis: string; dir: Dir; mode: When }> & ChartArg;
interface On {
  c: ChartController;
  m: ComparePlugin;
  keys: string[];
  key: string;
  s: FullCompare;
  arg: Arg;
}

export const LOOKS: CompareLook[] = ['line', 'step', 'area', 'candles', 'bars'];
const CLIP = 'chartwick.compare';

const plugin = (raw: unknown): { c: ChartController; m: ComparePlugin } | null => {
  const c = chartOf(raw);
  const m = comparesOf(c);
  return c && m ? { c, m } : null;
};

function find(raw: unknown): On | null {
  const p = plugin(raw);
  const arg = argOf<Arg>(raw) as Arg;
  const keys = (arg.ids ?? []).filter((k) => p?.m.get(k));
  const s = p && keys.length > 0 ? p.m.get(keys[0]) : undefined;
  return p && s ? { ...p, keys, key: keys[0], s, arg } : null;
}

/** A command about the compared symbols named in its argument. */
const about = (id: string, title: string, icon: string | undefined, run: (o: On) => void | Promise<void>, more: { on?(o: On): boolean; need?(o: On): boolean } = {}): Command => ({
  id: `compare.${id}`,
  title,
  category: 'chart',
  icon,
  // Each needs to know which symbol it is about, so the palette cannot offer it.
  hidden: true,
  when: (raw) => {
    const o = find(raw);
    return o !== null && (more.need?.(o) ?? true);
  },
  checked: more.on && ((raw) => {
    const o = find(raw);
    return o !== null && (more.on?.(o) ?? false);
  }),
  run: (raw) => {
    const o = find(raw);
    if (o) return run(o);
  },
});

const intervalsOf = (mode: When, tf: string): CompareState['only'] => {
  const now = intervalSeconds(tf);
  return { all: {}, above: { from: now }, below: { to: now }, only: { from: now, to: now } }[mode];
};

const same = (a: CompareState['only'], b: CompareState['only']): boolean => a?.from === b?.from && a?.to === b?.to;

/** Bars that look like candles are compared as candles, and so on; the rest as a line. */
const lookOf = (type: string): CompareLook => (type === 'bars' || type === 'step' || type === 'area' ? type : ['candles', 'hollow', 'heikin', 'volcandles'].includes(type) ? 'candles' : 'line');

/** Keeps a series to paste it into this or another chart. */
function copySeries(s: CompareState): void {
  clip = s;
  try {
    localStorage.setItem(CLIP, JSON.stringify(clip));
  } catch {
    // See readClip.
  }
  toast({ title: t('cmp.copied', { name: shortSymbol(s.symbol) }), timeout: 2000 });
}

let clip: CompareState | null = null;
function readClip(): CompareState | null {
  try {
    const raw = localStorage.getItem(CLIP);
    if (raw) clip = JSON.parse(raw) as CompareState;
  } catch {
    // Storage is blocked: copying then works inside this tab only.
  }
  return typeof clip?.symbol === 'string' ? clip : null;
}

/** Adds a symbol and says so when there is no room. */
export function addCompare(c: ChartController, symbol: string, o: AddCompare, look?: Partial<CompareState>): boolean {
  const ok = comparesOf(c)?.add(symbol, o, look) ?? null;
  if (ok === null) toast({ title: t('cmp.full', { n: MOST_COMPARES }), kind: 'error' });
  return ok !== null;
}

const list: Command[] = [
  {
    id: 'compare.add',
    title: 'cmp.add',
    category: 'chart',
    icon: 'compare',
    when: (raw) => plugin(raw) !== null,
    run: (raw) => {
      const p = plugin(raw);
      const arg = argOf<Arg>(raw) as Arg;
      if (!p) return;
      if (arg.symbol) addCompare(p.c, arg.symbol, { where: arg.where });
      else commands.run('symbol.search', { mode: 'compare', chart: p.c });
    },
  },
  {
    id: 'compare.removeAll',
    title: 'cmp.clear',
    category: 'chart',
    icon: 'trash',
    hidden: true,
    when: (raw) => (plugin(raw)?.m.list().length ?? 0) > 0,
    run: (raw) => {
      const m = plugin(raw)?.m;
      m?.remove(m.list().map((s) => s.key));
    },
  },
  {
    id: 'compare.paste',
    title: 'cmp.paste',
    category: 'chart',
    icon: 'paste',
    hidden: true,
    when: (raw) => plugin(raw) !== null && readClip() !== null,
    run: (raw) => {
      const c = plugin(raw)?.c;
      const from = readClip();
      if (!c || !from) return;
      const { key: _key, pane, scale, ...look } = from;
      addCompare(c, from.symbol, { where: pane && pane !== MAIN ? 'pane' : scale === 'second' ? 'second' : 'same' }, look);
    },
  },
  {
    id: 'scale.merge',
    title: 'scale.merge.right',
    category: 'chart',
    icon: 'scale',
    hidden: true,
    when: (raw) => chartOf(raw)?.scales.several() ?? false,
    run: (raw) => {
      const p = plugin(raw);
      const { side } = argOf<{ side: 'left' | 'right' }>(raw);
      if (!p) return;
      const label = t(`scale.merge.${side ?? 'right'}`);
      p.c.undo.group(label, () => {
        p.m.edit(label, (l) => l.map((s) => (s.scale === 'second' || s.axis ? { ...s, scale: 'same' as const, axis: '' } : s)));
        indicatorsOf(p.c)?.edit(label, (l) => l.map(({ scale, axis, ...i }) => (scale && scale !== 'second' && !axis ? { ...i, scale } : i)));
        if (side) editSettings(p.c, { scales: { side } }, label);
      });
    },
  },
  about('settings', 'cmp.settings', 'settings', async ({ c, key }) => (await import('./settings')).openCompareSettings(c, key)),
  about('visible', 'cmp.hide', 'eye-off', ({ m, keys, s }) => m.patch(keys, { visible: !s.visible }, t(s.visible ? 'cmp.hide' : 'cmp.show'))),
  about('remove', 'cmp.remove', 'trash', ({ m, keys }) => m.remove(keys)),
  about('makeMain', 'cmp.main', 'swap', ({ c, m, key, s }) => {
    const old = c.symbol;
    m.edit(t('cmp.main'), (l) => l.map((x) => (x.key === key ? { ...x, symbol: old } : x)));
    charts.host?.setSymbol(s.symbol, c);
  }),
  about('order', 'cmp.order', 'layers', ({ m, key, arg }) => m.order(key, arg.dir ?? 'front')),
  about('type', 'cmp.type', undefined, ({ m, keys, arg }) => m.patch(keys, { type: arg.type ?? 'line' }, t('cmp.type')), { on: ({ s, arg }) => s.type === arg.type }),
  about('move', 'cmp.move', undefined, ({ m, key, arg }) => {
    const pane = m.target(key, arg.to ?? 'main');
    if (pane) m.patch([key], { pane }, t('cmp.move'));
  }, { need: ({ m, key, arg }) => m.target(key, arg.to ?? 'main') !== null }),
  about('scale', 'cmp.scale', 'scale', ({ m, keys, arg }) => m.patch(keys, { scale: arg.scale ?? 'same', axis: arg.axis ?? '' }, t('cmp.scale')), {
    on: ({ s, arg }) => s.scale === arg.scale && s.axis === (arg.axis ?? ''),
  }),
  about('intervals', 'cmp.intervals', undefined, ({ c, m, keys, arg }) => m.patch(keys, { only: intervalsOf(arg.mode ?? 'all', c.tf) }, t('cmp.intervals')), {
    on: ({ c, s, arg }) => same(s.only, intervalsOf(arg.mode ?? 'all', c.tf)),
  }),
  about('copy', 'cmp.copy', 'copy', ({ s }) => copySeries(sparse(s))),
  {
    id: 'chart.series.copy',
    title: 'cmp.copyBars',
    category: 'chart',
    icon: 'copy',
    when: (raw) => plugin(raw) !== null,
    run: (raw) => {
      const c = plugin(raw)?.c;
      if (c) copySeries({ key: 'c1', symbol: c.symbol, type: lookOf(c.type), scale: 'same' });
    },
  },
];

const cmd = (command: string, arg: unknown, look: object = {}): ContextEntry => ({ command, arg, ...look });

function sections(x: MenuContext): MenuSection[] {
  const c = x.chart;
  const m = comparesOf(c);
  const key = x.ids?.[0] ?? '';
  const s = m?.get(key);
  if (!c || !m || !s) return [];
  const a = { chart: c, ids: x.ids };
  return [
    // Alert, settings and remove at the top, as for a drawing and an indicator.
    {
      id: 'alert',
      order: 10,
      items: [cmd('alert.create', { chart: c, symbol: s.symbol, price: x.price !== undefined && x.pane === s.pane ? m.view(key)?.priceAt(x.price) : m.lastPrice(key) }, { label: 'alert.new.on', vars: { symbol: shortSymbol(s.symbol) } })],
    },
    { id: 'settings', order: 20, items: [cmd('compare.settings', a), cmd('compare.visible', a, s.visible ? {} : { label: 'cmp.show', icon: 'eye' }), cmd('compare.remove', a, { danger: true })] },
    { id: 'view', order: 30, items: [cmd('compare.makeMain', a), cmd('symbol.info', { symbol: s.symbol }), addToMenu([s.symbol])] },
    {
      id: 'look',
      order: 60,
      items: [
        { label: 'cmp.type', icon: 'type-line', submenu: LOOKS.map((type) => cmd('compare.type', { ...a, type }, { label: `cmp.look.${type}` })) },
        { label: 'cmp.order', icon: 'layers', submenu: (['front', 'back', 'forward', 'backward'] as const).map((dir) => cmd('compare.order', { ...a, dir }, { label: `ind.order.${dir}`, icon: undefined })) },
        { label: 'cmp.intervals', icon: 'clock', submenu: (['above', 'below', 'only', 'all'] as const).map((mode) => cmd('compare.intervals', { ...a, mode }, { label: `cmp.intervals.${mode}` })) },
        {
          label: 'cmp.move',
          icon: 'panes',
          submenu: ['above', 'below', 'new', 'main'].filter((to) => m.target(key, to) !== null).map((to) => cmd('compare.move', { ...a, to }, { label: `cmp.move.${to}` })),
        },
        {
          label: 'cmp.scale',
          icon: 'scale',
          submenu: [
            cmd('compare.scale', { ...a, scale: 'same' }, { label: 'cmp.scale.same' }),
            cmd('compare.scale', { ...a, scale: 'second' }, { label: `scale.second.${c.scales.secondSide()}` }),
            ...axisChoices(c, s.pane, s.axis).map(({ label, ...to }) => cmd('compare.scale', { ...a, ...to }, { label })),
            cmd('compare.scale', { ...a, scale: 'none' }, { label: 'cmp.scale.none' }),
          ],
        },
      ],
    },
    { id: 'copy', order: 75, items: [cmd('compare.copy', a), cmd('symbol.copy', { chart: c, symbol: s.symbol })] },
    { id: 'more', order: 100, items: [panelEntry('objects')] },
  ];
}

export function registerCompare(): () => void {
  const off = [
    commands.register(list),
    contextMenus.register('compare', sections),
    contextMenus.register(['chart.series', 'legend.symbol'], (x) => [
      { id: 'objects', order: 50, items: [cmd('compare.add', { chart: x.chart })] },
      { id: 'copy', order: 75, items: [cmd('chart.series.copy', { chart: x.chart })] },
    ], { order: 5 }),
    contextMenus.register('chart.empty', (x) => {
      const n = comparesOf(x.chart)?.list().length ?? 0;
      const a = { chart: x.chart };
      return [
        { id: 'clipboard', order: 40, items: [readClip() && cmd('compare.paste', a, { vars: { name: shortSymbol(readClip()?.symbol ?? '') } })] },
        { id: 'objects', order: 50, items: [cmd('compare.add', a)] },
        { id: 'remove', order: 90, items: [n > 0 && cmd('compare.removeAll', a, { label: 'cmp.removeAll', vars: { n }, danger: true })] },
      ];
    }, { order: 5 }),
    objectTree.addSource({
      id: 'compares',
      order: 5,
      items: (c) =>
        (comparesOf(c)?.list() ?? []).map((s) => ({
          id: s.key,
          title: shortSymbol(s.symbol),
          icon: 'compare',
          pane: s.pane,
          visible: s.visible,
          menu: { target: 'compare', chart: c, pane: s.pane, ids: [s.key] },
          arg: { chart: c, ids: [s.key] },
          hide: 'compare.visible',
          remove: 'compare.remove',
          open: 'compare.settings',
        })),
      watch: (c, changed) => comparesOf(c)?.events.on('changed', changed) ?? (() => undefined),
    }),
  ];
  return () => off.forEach((f) => f());
}
