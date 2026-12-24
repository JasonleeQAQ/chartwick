import type { ChartController } from '../chart/controller';
import type { LegendAction, LegendRow, LegendValue } from '../chart/legend';
import type { IndicatorInstance } from '../chart/state';
import { commands } from '../core/commands';
import { t } from '../core/i18n';
import type { IndicatorRunResult } from '../net/types';
import type { IndicatorManager } from './manager';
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
  actions(r: IndicatorRunResult, inst: IndicatorInstance): Array<{ id: string; icon: string; tip: string; command: string }>;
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
    detail: () => (e.inst.styles?.statusInputs === false ? '' : m.inputText(key)),
    label: () => m.label(key),
    tip: () => m.title(key),
    visible: () => shownAt(e.inst, c.tf),
    selected: () => m.selection === key,
    values: (i) => m.values(key, i),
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
      ...(e.result ? rowExtras.flatMap((x) => x.actions(e.result as IndicatorRunResult, e.inst)).map((a) => act(a.id, a.icon, a.tip, a.command)) : []),
      ...(e.native ? [] : [act('source', 'code', 'ind.source', 'indicator.source')]),
      act('remove', 'x', 'common.remove', 'indicator.remove'),
    ],
  };
}

const nativeStatus = (v: NativeView): { kind: 'loading' | 'error'; text: string } | null => {
  const text = v.problem();
  return text ? { kind: 'error', text } : v.loading ? { kind: 'loading', text: '…' } : null;
};

export const nativeText = (inst: IndicatorInstance, v: NativeView | undefined): string =>
  [nativeDef(inst.id)?.detail(nativeValues(inst.id, inst.inputs)), v?.tf].filter(Boolean).join(' · ');
