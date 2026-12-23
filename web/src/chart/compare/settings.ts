import { shortSymbol } from '../../core/format';
import { t } from '../../core/i18n';
import { intervalSeconds } from '../../core/time';
import { INTERVAL_GROUPS } from '../../core/time-input';
import { settingsDialog } from '../../ui/dialog';
import type { OptionSpec, SelectChoice, Values } from '../../ui/options';
import type { ChartController } from '../controller';
import { pinChoices, pinValue, readPin } from '../axes/menu';
import type { CompareScale, CompareState } from '../state';
import { LOOKS } from './commands';
import { COMPARE_DEFAULTS, comparesOf, type FullCompare } from './manager';

const lines = (v: Values): boolean => v.type !== 'candles' && v.type !== 'bars';

const intervals = (none: string): SelectChoice[] => [
  { value: 0, label: none },
  ...INTERVAL_GROUPS.flatMap((g) => g.items).map((tf) => ({ value: intervalSeconds(tf), label: tf })),
];

const specs = (c: ChartController, now: FullCompare): OptionSpec[] => [
  { kind: 'bool', key: 'visible', label: 'cmp.visible' },
  { kind: 'select', key: 'type', label: 'cmp.type', choices: LOOKS.map((value) => ({ value, label: `cmp.look.${value}` })) },
  { kind: 'color', key: 'color', label: 'type.opt.color', when: lines },
  { kind: 'lineWidth', key: 'width', label: 'type.opt.width', inline: true, when: lines },
  { kind: 'source', key: 'source', label: 'type.opt.source', when: lines },
  { kind: 'color', key: 'up', label: 'set.up', when: (v) => !lines(v) },
  { kind: 'color', key: 'down', label: 'set.down', inline: true, when: (v) => !lines(v) },
  {
    kind: 'select',
    key: 'scale',
    label: 'cmp.scale',
    choices: [
      { value: 'same', label: 'cmp.scale.same' },
      { value: 'second', label: `scale.second.${c.scales.secondSide()}` },
      ...pinChoices(c, now.pane, now.axis),
      { value: 'none', label: 'cmp.scale.none' },
    ],
  },
  { kind: 'select', key: 'from', label: 'goto.from', group: 'cmp.intervals', choices: intervals('cmp.intervals.all') },
  { kind: 'select', key: 'to', label: 'goto.to', choices: intervals('cmp.intervals.all') },
];

export function openCompareSettings(c: ChartController, key: string): void {
  const m = comparesOf(c);
  const start = m?.get(key);
  if (!m || !start) return;
  const toValues = (s: FullCompare): Values => ({ ...s, scale: pinValue(s.scale, s.axis), from: s.only.from ?? 0, to: s.only.to ?? 0 });
  const build = (v: Values): CompareState => {
    const { from, to, ...rest } = v as Values & { from: number; to: number };
    return { ...(rest as unknown as FullCompare), ...readPin<CompareScale>(v.scale), only: { ...(from ? { from } : {}), ...(to ? { to } : {}) } };
  };
  const put = (s: CompareState): void => m.apply(m.list().map((x) => (x.key === key ? s : x)));
  const values = toValues(start);
  settingsDialog({
    title: shortSymbol(start.symbol),
    tabs: [{ id: 'style', title: 'cmp.type', specs: specs(c, start) }],
    values,
    defaults: { ...values, ...COMPARE_DEFAULTS, pane: start.pane, from: 0, to: 0 },
    onChange: (v) => put(build(v)),
    onOk: (v) => {
      put(start);
      m.edit(`${t('common.settings')}: ${shortSymbol(start.symbol)}`, (l) => l.map((x) => (x.key === key ? build(v) : x)));
    },
  });
}
