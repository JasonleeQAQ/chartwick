import type { ChartController } from '../../chart/controller';
import {
  areaSpec,
  developingSpecs,
  hourSpecs,
  labelsSpec,
  levelSpecs,
  modeSpec,
  partSpecs,
  periodDefaults,
  periodSpecs,
  placeSpecs,
  rowSpecs,
  tpoDefaults,
  tpoLevelSpecs,
  tpoLookSpecs,
  tpoSpecs,
  volumeDefaults,
  volumeLookSpecs,
} from '../../chart/profile/options';
import type { SettingsTab } from '../../ui/dialog';
import type { OptionSpec, Values } from '../../ui/options';
import './messages';
import { NATIVE, registerNative, type NativeDef } from './registry';

const tabs = (inputs: OptionSpec[], look: OptionSpec[]): SettingsTab[] => [
  { id: 'inputs', title: 'ind.inputs', specs: inputs },
  { id: 'style', title: 'ind.style', specs: look },
];

// The drawing code is only fetched when one of them comes onto a chart.
const visibleRange: NativeDef['load'] = async () => {
  const { VisibleRangeView } = await import('./views');
  return (c, h) => new VisibleRangeView(c, h);
};
const fixedRange: NativeDef['load'] = async () => {
  const { FixedRangeView } = await import('./views');
  return (c, h) => new FixedRangeView(c, h);
};
const autoAnchored: NativeDef['load'] = async () => {
  const { AutoAnchoredView } = await import('./views');
  return (c, h) => new AutoAnchoredView(c, h);
};
const periods =
  (kind: 'volume' | 'tpo', how: { hd?: boolean; intraday?: boolean } = {}): NativeDef['load'] =>
  async () => {
    const { PeriodView } = await import('../../chart/profile/view');
    return (c, h) => new PeriodView(c, h, kind, how);
  };

const rowText = (v: Values): string => `${v.rowLayout === 'ticks' ? `${v.ticks}t` : v.rowLayout === 'auto' ? '' : v.rows} ${v.valueArea}%`.trim();

/** What all volume profiles have in common; `inputs` come first in the form. */
const volume = (id: string, alias: string, inputs: OptionSpec[], defaults: Values, more: Pick<NativeDef, 'load'> & Partial<NativeDef>): NativeDef => ({
  id: `${NATIVE}${id}`,
  name: `native.${id}`,
  alias: `volume profile ${id} ${alias} 成交量分布 筹码分布 筹码峰`,
  defaults: { ...volumeDefaults, ...defaults },
  tabs: tabs(
    [...inputs, ...(id === 'svphd' ? [] : rowSpecs), modeSpec, areaSpec],
    [...placeSpecs, ...volumeLookSpecs, ...levelSpecs, labelsSpec, ...developingSpecs],
  ),
  detail: rowText,
  ...more,
});

/** The middle of what is on screen, to be dragged where it is wanted. */
function middle(c: ChartController): Values {
  const { bars } = c.data;
  const { from, to } = c.visibleBars();
  const at = (share: number): number | undefined => bars[Math.round(from + (to - from) * share)]?.srcFrom;
  return { start: at(0.3), end: at(0.7) };
}

const intraday = { period: 'day', every: 1 };

registerNative(
  volume('vrvp', 'visible range', [], { width: 30, side: 'right' }, { load: visibleRange }),
  volume(
    'frvp',
    'fixed range',
    [
      { kind: 'datetime', key: 'start', label: 'native.opt.start' },
      { kind: 'datetime', key: 'end', label: 'native.opt.end' },
    ],
    { width: 60 },
    { load: fixedRange, initial: middle },
  ),
  volume('svp', 'session', hourSpecs, { ...periodDefaults, ...intraday }, { load: periods('volume', { intraday: true }) }),
  volume('svphd', 'session hd high definition', hourSpecs, { ...periodDefaults, ...intraday }, {
    load: periods('volume', { intraday: true, hd: true }),
    detail: (v) => `${v.valueArea}%`,
  }),
  volume('pvp', 'periodic', periodSpecs, { ...periodDefaults, period: 'week' }, { load: periods('volume') }),
  volume(
    'aavp',
    'auto anchored',
    [
      {
        kind: 'select',
        key: 'anchor',
        label: 'native.opt.anchor',
        choices: [
          { value: 'auto', label: 'profile.period.auto' },
          { value: 'highest', label: 'native.anchor.highest' },
          { value: 'lowest', label: 'native.anchor.lowest' },
          ...['day', 'week', 'month', 'quarter', 'year'].map((value) => ({ value, label: `profile.period.${value}` })),
        ],
      },
      { kind: 'int', key: 'length', label: 'native.opt.length', min: 2, max: 20_000, when: (v) => v.anchor === 'highest' || v.anchor === 'lowest' },
    ],
    { anchor: 'auto', length: 200, width: 30 },
    { load: autoAnchored },
  ),
  {
    id: `${NATIVE}tpo`,
    name: 'native.tpo',
    alias: 'tpo market profile time price opportunity stpo 时间价格机会 市场轮廓 四度空间',
    defaults: { ...tpoDefaults },
    tabs: tabs([...tpoSpecs, ...partSpecs, ...hourSpecs], [...tpoLookSpecs, ...levelSpecs, ...tpoLevelSpecs, labelsSpec]),
    detail: (v) => `${v.block}m ${rowText(v)}`,
    load: periods('tpo'),
  },
);
