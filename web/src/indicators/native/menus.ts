import type { ChartController } from '../../chart/controller';
import { argOf, chartOf, editValue, type ChartArg } from '../../chart/host';
import type { ProfileHit } from '../../chart/profile/layer';
import type { PeriodView } from '../../chart/profile/view';
import { chartType } from '../../chart/types/registry';
import type { TypeHit } from '../../chart/types/session-profile';
import { commands, type Command } from '../../core/commands';
import { contextMenus, type ContextEntry, type MenuContext, type MenuSection } from '../../core/contextmenu';
import { t } from '../../core/i18n';
import type { Values } from '../../ui/options';
import { indicatorsOf } from '../manager';
import { isNative, nativeValues } from './registry';

interface OptionArg {
  key?: string;
  /** Missing: switches a yes/no option */
  value?: unknown;
  /** Several at once instead of `key` */
  patch?: Values;
}
type Arg = Partial<OptionArg> & ChartArg;

/** Only views with one profile per period have these; their class would bring all of the drawing code. */
const isPeriods = (v: Partial<PeriodView> | undefined): v is PeriodView => v?.profiles !== undefined;

interface Target {
  values: Values;
  view?: unknown;
  set(patch: Values, label: string): void;
}

/** Whose options a command changes: a native indicator, or the chart type when none is named. */
function targetOf(raw: unknown): { c: ChartController; arg: Arg; o: Target } | null {
  const c = chartOf(raw);
  if (!c) return null;
  const arg = argOf<OptionArg>(raw);
  const key = arg.ids?.[0];
  if (key === undefined) {
    const { type } = c;
    const set = (patch: Values, label: string): void => {
      editValue(c, label, () => c.typeOptions(), (v) => c.setType(type, v), () => c.setType(type, patch));
      c.changed();
    };
    return { c, arg, o: { values: c.typeOptions(), set } };
  }
  const m = indicatorsOf(c);
  const inst = m?.get(key);
  if (!m || !inst || !isNative(inst.id)) return null;
  return { c, arg, o: { values: nativeValues(inst.id, inst.inputs), view: m.nativeView(key), set: (p) => m.setOptions(key, p) } };
}

const patchOf = ({ arg, o }: { arg: Arg; o: Target }): Values =>
  arg.patch ?? (arg.key ? { [arg.key]: arg.value === undefined ? o.values[arg.key] !== true : arg.value } : {});

/** Boundaries of joined periods inside the profile under the pointer */
function joined(raw: unknown): { x: NonNullable<ReturnType<typeof targetOf>>; all: number[]; here: number[]; start: number | null } | null {
  const x = targetOf(raw);
  if (!x || x.arg.time === undefined) return null;
  const view = (x.o.view ?? (x.arg as { view?: unknown }).view) as Partial<PeriodView> | undefined;
  if (!isPeriods(view)) return null;
  const s = view.profiles.startOf(x.arg.time, view.config());
  const item = view.layer.at(s?.start ?? null);
  const all = (x.o.values.merged as number[] | undefined) ?? [];
  return { x, all, here: item ? all.filter((n) => n > item.from && n <= item.to) : [], start: s && s.before !== null ? s.start : null };
}

const list: Command[] = [
  {
    id: 'profile.option',
    title: 'menu.settings',
    category: 'chart',
    hidden: true,
    when: (raw) => targetOf(raw) !== null,
    checked: (raw) => {
      const x = targetOf(raw);
      const { key, value } = x?.arg ?? {};
      return x && key ? x.o.values[key] === (value === undefined ? true : value) : false;
    },
    run: (raw) => {
      const x = targetOf(raw);
      if (x) x.o.set(patchOf(x), t(chartType(x.c.type).title));
    },
  },
  {
    id: 'profile.merge',
    title: 'profile.menu.merge',
    category: 'chart',
    hidden: true,
    when: (raw) => (joined(raw)?.start ?? null) !== null,
    run: (raw) => {
      const j = joined(raw);
      if (j && j.start !== null) j.x.o.set({ merged: [...j.all, j.start].sort((a, b) => a - b) }, t('profile.menu.merge'));
    },
  },
  {
    id: 'profile.unmerge',
    title: 'profile.menu.unmerge',
    category: 'chart',
    hidden: true,
    when: (raw) => (joined(raw)?.here.length ?? 0) > 0,
    run: (raw) => {
      const j = joined(raw);
      if (j) j.x.o.set({ merged: j.all.filter((n) => !j.here.includes(n)) }, t('profile.menu.unmerge'));
    },
  },
  {
    id: 'profile.takeVisible',
    title: 'native.menu.visible',
    category: 'chart',
    hidden: true,
    when: (raw) => targetOf(raw) !== null,
    run: (raw) => {
      const x = targetOf(raw);
      if (!x) return;
      const { bars } = x.c.data;
      const { from, to } = x.c.visibleBars();
      if (bars[from] && bars[to]) x.o.set({ start: bars[from].srcFrom, end: bars[to].srcFrom }, t('native.menu.visible'));
    },
  },
];

const cmd = (command: string, arg: unknown, look: object = {}): ContextEntry => ({ command, arg, ...look });

/** Items for a profile or for the options of a chart type. `a`: what tells the commands whose options they are. */
function optionItems(v: Values, a: object, x: MenuContext, hit: ProfileHit | undefined): MenuSection[] {
  const c = x.chart as ChartController;
  const has = (k: string): boolean => k in v;
  const toggle = (key: string, label: string): ContextEntry | false => has(key) && cmd('profile.option', { ...a, key }, { label });
  const choose = (key: string, label: string, values: unknown[], name: (v: unknown) => string): ContextEntry | false =>
    has(key) && { label, submenu: values.map((value) => cmd('profile.option', { ...a, key, value }, { label: name(value) })) };
  const p = hit?.item.volume ?? hit?.item.tpo;
  const isProfile = has('pocShow') && has('extendPoc');
  const at = { ...a, time: hit?.item.from };
  return [
    {
      id: 'price',
      order: 20,
      items: p
        ? (['poc', 'vah', 'val'] as const).map((k) =>
            cmd('price.copy', { chart: c, price: p[k] }, { label: 'profile.menu.copyLevel', vars: { level: k.toUpperCase(), price: c.formatPrice(p[k]) } }),
          )
        : [],
    },
    {
      id: 'profile',
      order: 55,
      items: [
        has('merged') && hit && cmd('profile.merge', at),
        has('merged') && hit && cmd('profile.unmerge', at),
        has('merged') &&
          (v.merged as unknown[]).length > 0 &&
          cmd('profile.option', { ...a, patch: { merged: [] } }, { label: 'profile.menu.unmergeAll' }),
        isProfile && has('mode') && choose('mode', 'profile.opt.mode', ['updown', 'total', 'delta'], (m) => `profile.mode.${m}`),
        isProfile && {
          label: 'profile.menu.show',
          submenu: [
            toggle('pocShow', 'profile.opt.poc'),
            toggle('vaShow', 'profile.opt.va'),
            toggle('devPoc', 'profile.opt.devPoc'),
            toggle('devVa', 'profile.opt.devVa'),
            toggle('numbers', 'profile.opt.numbers'),
            toggle('singles', 'profile.opt.singles'),
            toggle('balance', 'profile.opt.showBalance'),
            toggle('openClose', 'profile.opt.openClose'),
          ].filter((i): i is ContextEntry => i !== false),
        },
        isProfile && choose('extendPoc', 'profile.opt.extendPoc', ['none', 'touch', 'right'], (m) => `profile.extend.${m}`),
        isProfile && choose('extendVa', 'profile.opt.extendVa', ['none', 'touch', 'right'], (m) => `profile.extend.${m}`),
        has('split') && toggle('split', 'profile.opt.split'),
        choose('bars', 'profile.opt.bars', ['full', 'faint', 'none'], (m) => `profile.bars.${m}`),
      ],
    },
  ];
}

const RANGES = [1, 10, 100, 1000];

/** Quick options of the present chart type. */
function typeSections(x: MenuContext): MenuSection[] {
  const c = x.chart;
  if (!c) return [];
  const def = chartType(c.type);
  if (def.group < 4 && def.id !== 'renko') return [];
  const v = c.typeOptions();
  const hit = x.data as Partial<TypeHit> | undefined;
  const a = { chart: c, view: hit?.view };
  const toggle = (key: string): ContextEntry | false => key in v && cmd('profile.option', { ...a, key }, { label: `type.opt.${key}` });
  return [
    ...optionItems(v, a, x, hit?.profile),
    {
      id: 'type',
      order: 56,
      items: [
        def.id === 'footprint' && {
          label: 'footprint.opt.mode',
          submenu: ['bidask', 'delta', 'total', 'ladder'].map((value) =>
            cmd('profile.option', { ...a, key: 'mode', value }, { label: `footprint.mode.${value}` }),
          ),
        },
        def.id === 'footprint' && cmd('profile.option', { ...a, key: 'imbalances' }, { label: 'footprint.opt.imbalances' }),
        def.id === 'footprint' && cmd('profile.option', { ...a, key: 'summary' }, { label: 'footprint.opt.summary' }),
        def.id === 'range' && {
          label: 'type.menu.rangeSize',
          submenu: RANGES.map((n) =>
            cmd('profile.option', { ...a, patch: { method: 'ticks', ticks: n } }, {
              label: 'type.rangeOf',
              vars: { n },
              checked: v.method === 'ticks' && v.ticks === n,
            }),
          ),
        },
        toggle('projection'),
        toggle('wicks'),
        toggle('phantom'),
        toggle('oneStepBack'),
        cmd('chart.typeOptions', { chart: c }, { label: 'type.menu.settings', vars: { name: t(def.title) } }),
      ],
    },
  ];
}

function nativeSections(x: MenuContext): MenuSection[] {
  const m = indicatorsOf(x.chart);
  const inst = m?.get(x.ids?.[0] ?? '');
  if (!m || !inst || !isNative(inst.id)) return [];
  const v = nativeValues(inst.id, inst.inputs);
  const a = { chart: x.chart, ids: [inst.key] };
  const hit = x.data && typeof x.data === 'object' && 'item' in x.data ? (x.data as ProfileHit) : undefined;
  const bar = x.time === undefined ? undefined : x.chart?.data.bars[x.chart.data.indexAt(x.time)]?.srcFrom;
  const range = inst.id === 'native:frvp';
  return [
    {
      id: 'range',
      order: 15,
      items: range
        ? [
            bar !== undefined && bar < Number(v.end) && cmd('profile.option', { ...a, key: 'start', value: bar }, { label: 'native.menu.start', checked: undefined }),
            bar !== undefined && bar > Number(v.start) && cmd('profile.option', { ...a, key: 'end', value: bar }, { label: 'native.menu.end', checked: undefined }),
            cmd('profile.takeVisible', a),
          ]
        : [],
    },
    ...optionItems(v, a, x, hit),
  ];
}

export function registerProfileMenus(): () => void {
  const off = [
    commands.register(list),
    contextMenus.register(['chart.series', 'legend.symbol'], typeSections),
    contextMenus.register(['indicator', 'legend.indicator'], nativeSections),
  ];
  return () => off.forEach((f) => f());
}
