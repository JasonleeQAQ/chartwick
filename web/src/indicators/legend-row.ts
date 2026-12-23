import type { ChartController } from '../chart/controller';
import type { LegendAction, LegendRow, LegendValue } from '../chart/legend';
import type { IndicatorInstance } from '../chart/state';
import { commands } from '../core/commands';
import { formatVolume } from '../core/format';
import { t } from '../core/i18n';
import type { IndicatorRunResult } from '../net/types';
import { plotValues, type PlotValue } from './data';
import type { IndicatorManager } from './manager';
import { lowerValue } from './lower';
import { optionName, settingNames } from './option-names';
import { nativeDef, nativeValues, type NativeView } from './native/registry';
import { shownAt } from './order';

export interface RowSource {
  readonly inst: IndicatorInstance;
  readonly pane: string;
  readonly result?: IndicatorRunResult;
  readonly native?: NativeView;
  readonly loading: boolean;
  readonly error?: string;
}

/** What app/later.ts adds to the row of an indicator with a result: values before those of its plots, buttons before the source. */
export interface RowExtra {
  values(r: IndicatorRunResult): LegendValue[];
  actions(r: IndicatorRunResult): Array<{ id: string; icon: string; tip: string; command: string }>;
}
export const rowExtras: RowExtra[] = [];

/** The legend's row of one indicator. Everything is read from `e` when the row is drawn. */
export function legendRow(c: ChartController, m: IndicatorManager, e: RowSource, title: () => string): LegendRow {
  const { key } = e.inst;
  const arg = { chart: c.id, ids: [key] };
  const act = (id: string, icon: string, tip: string, command: string): LegendAction => ({
    id,
    icon,
    tip: t(tip),
    run: () => commands.run(command, arg),
  });
  return {
    id: key,
    pane: e.pane,
    // One that comes back by undo stands where it was, not at the end.
    get order() {
      return 1 + m.list().findIndex((i) => i.key === key);
    },
    target: 'legend.indicator',
    title,
    detail: () => (e.native ? nativeText(e.inst, e.native) : inputText(m, key)),
    visible: () => shownAt(e.inst, c.tf),
    selected: () => m.selection === key,
    values: (i) => (e.native ? e.native.legend(i) : values(c, e.result, i)),
    status: () => {
      if (e.native) return nativeStatus(e.native);
      if (e.error) return { kind: 'error', text: e.error };
      return e.loading ? { kind: 'loading', text: '…' } : null;
    },
    onSelect: () => m.select(key),
    onOpen: () => commands.run('indicator.settings', arg),
    actions: () => [
      act('visible', e.inst.visible ? 'eye' : 'eye-off', e.inst.visible ? 'ind.hide' : 'ind.show', 'indicator.visible'),
      act('settings', 'settings', 'ind.settings', 'indicator.settings'),
      ...(e.result ? rowExtras.flatMap((x) => x.actions(e.result as IndicatorRunResult)).map((a) => act(a.id, a.icon, a.tip, a.command)) : []),
      ...(e.native ? [] : [act('source', 'code', 'ind.source', 'indicator.source')]),
      act('remove', 'x', 'common.remove', 'indicator.remove'),
    ],
  };
}

const nativeStatus = (v: NativeView): { kind: 'loading' | 'error'; text: string } | null => {
  const text = v.problem();
  return text ? { kind: 'error', text } : v.loading ? { kind: 'loading', text: '…' } : null;
};

const nativeText = (inst: IndicatorInstance, v: NativeView): string =>
  [nativeDef(inst.id)?.detail(nativeValues(inst.id, inst.inputs)), v.tf].filter(Boolean).join(' · ');

function inputText(m: IndicatorManager, key: string): string {
  if (m.get(key)?.styles?.statusInputs === false) return '';
  if (settingNames.has(m.get(key)?.id ?? '')) return '';
  const { specs, values: v } = m.inputValues(key);
  return specs
    .filter((s) => !s.quiet && s.kind !== 'color' && s.kind !== 'bool')
    .map((s) => optionName(m.get(key)?.id, String(v[s.id])))
    .filter(Boolean)
    .join(' ');
}

function values(c: ChartController, result: IndicatorRunResult | undefined, index: number | null): LegendValue[] {
  if (!result) return [];
  const bar = index === null ? null : c.data.bars[index];
  const plots = plotValues(result, bar ? bar.srcTo : null).map((v) => ({ text: valueText(c, result, v), color: v.color }));
  return [...lowerValue(c, result), ...rowExtras.flatMap((x) => x.values(result)), ...plots];
}

/** Decimals a script asks for; without a wish (below 0) those of the symbol. */
export const digitsOf = (c: ChartController, wanted: number | undefined): number => (wanted === undefined || wanted < 0 ? c.decimals() : Math.min(8, wanted));

/** A value as the script wants it written: volume shortened, percent, own digits, else as a price of the chart. */
export function valueText(c: ChartController, result: IndicatorRunResult, v: PlotValue): string {
  if (v.value === null) return '—';
  const format = v.format ?? result.format;
  if (format === 'volume') return formatVolume(v.value);
  const digits = digitsOf(c, v.precision ?? result.precision);
  if (format === 'percent') return `${v.value.toFixed(digits)}%`;
  return result.pane === 'overlay' && v.precision === undefined ? c.formatPrice(v.value) : v.value.toFixed(digits);
}
