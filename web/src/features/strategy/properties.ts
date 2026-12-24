import type { IndicatorInstance } from '../../chart/state';
import { deepEqual } from '../../core/equal';
import { t } from '../../core/i18n';
import { debounce } from '../../core/scheduler';
import { setStrategy } from '../../indicators/edits';
import { indicatorsOf } from '../../indicators/manager';
import { button } from '../../ui/dialog';
import { h } from '../../ui/dom';
import { toast } from '../../ui/toast';
import { buildForm, type Form } from '../../ui/form';
import type { OptionSpec, Values } from '../../ui/options';
import { alerts } from '../../panels/alerts/service';
import { defaultProps } from './defaults';
import type { TabContext, TabView } from './parts';
import { tester } from './service';
import { staleAlerts, withProps } from './stale-alerts';
import type { StrategyConfig, StrategyProps } from './types';

const CURRENCIES = ['USD', 'EUR', 'GBP', 'JPY', 'CHF', 'CAD', 'AUD', 'NZD', 'CNY', 'HKD', 'SGD', 'INR', 'KRW'];
const p = (key: keyof StrategyConfig): { key: string; label: string; tooltip?: string } => {
  const tip = `strategy.prop.${key}.tip`;
  const text = t(tip);
  return { key, label: `strategy.prop.${key}`, tooltip: text === tip ? undefined : text };
};
const choices = (key: string, values: string[]): Array<{ value: string; label: string }> => values.map((value) => ({ value, label: `strategy.prop.${key}.${value}` }));

/** The form of a strategy's properties; `script` are its own values. */
export function propertySpecs(script: StrategyConfig): OptionSpec[] {
  const currencies = Array.from(new Set([script.currency, ...CURRENCIES])).filter(Boolean);
  const money = 'strategy.props.account';
  const costs = 'strategy.props.costs';
  const fills = 'strategy.props.fills';
  const when = 'strategy.props.when';
  return [
    { ...p('initialCapital'), kind: 'number', min: 0.01, max: 1e15, group: money },
    { ...p('currency'), kind: 'select', choices: currencies.map((c) => ({ value: c, label: c })), group: money },
    { ...p('qtyValue'), kind: 'number', min: 0, max: 1e15, group: money },
    { ...p('qtyType'), kind: 'select', choices: choices('qtyType', ['fixed', 'cash', 'percent_of_equity']), group: money, inline: true },
    { ...p('pyramiding'), kind: 'int', min: 0, max: 1000, group: money },
    { ...p('marginLong'), kind: 'number', min: 0, max: 1000, unit: '%', group: money },
    { ...p('marginShort'), kind: 'number', min: 0, max: 1000, unit: '%', group: money },
    { ...p('riskFreeRate'), kind: 'number', min: -100, max: 1000, unit: '%', group: money },
    { ...p('commissionValue'), kind: 'number', min: 0, max: 1e9, group: costs },
    { ...p('commissionType'), kind: 'select', choices: choices('commissionType', ['percent', 'cash_per_order', 'cash_per_contract']), group: costs, inline: true },
    { ...p('slippage'), kind: 'int', min: 0, max: 1e6, unit: t('strategy.ticks'), group: costs },
    { ...p('fillLimits'), kind: 'int', min: 0, max: 1e6, unit: t('strategy.ticks'), group: fills },
    { ...p('barMagnifier'), kind: 'bool', group: fills },
    { ...p('processOnClose'), kind: 'bool', group: fills },
    { ...p('closeRule'), kind: 'select', choices: choices('closeRule', ['FIFO', 'ANY']), group: fills },
    { ...p('calcOnOrderFills'), kind: 'bool', group: when },
    { ...p('calcOnEveryTick'), kind: 'bool', group: when },
    { ...p('calcOnEveryHistoryTick'), kind: 'bool', group: when },
  ];
}

/** What of `values` differs from the script, or nothing. */
export function changedProps(script: StrategyConfig, values: Values): StrategyProps | undefined {
  const out = Object.fromEntries(Object.entries(script).flatMap(([k, own]) => (values[k] === undefined || values[k] === null || values[k] === own ? [] : [[k, values[k]]])));
  return Object.keys(out).length > 0 ? (out as StrategyProps) : undefined;
}

const store = (s: TabContext['s'], props: StrategyProps | undefined): void => {
  const m = indicatorsOf(s.c);
  if (m) setStrategy(m, s.key, props);
};

export function createProperties(): TabView {
  let form: Form | null = null;
  let about = '';
  let script: StrategyConfig | null = null;
  let ctx: TabContext | null = null;
  const reset = button(t('strategy.props.reset'), () => put(undefined));
  const keep = button(t('strategy.props.keep'), () => ctx && import('./commands').then((m) => ctx && m.keepAsDefault(ctx.s)).then(() => ctx && state(indicatorsOf(ctx.s.c)?.get(ctx.s.key)?.strategy)));
  const inputs = button(t('strategy.props.inputs'), () => ctx && void import('../../core/commands').then(({ commands }) => ctx && commands.run('indicator.settings', { chart: ctx.s.c, ids: [ctx.s.key] })));
  const note = h('p', { class: 'st-hint' });
  const holder = h('div');
  const late = h('span');
  const follow = button(t('strategy.props.alerts.use'), () => void giveAlerts());
  const lateRow = h('p', { class: 'st-hint', data: { hint: 'alerts' }, hidden: true }, late, ' ', follow);
  const el = h('div', { class: 'st-form' }, holder, note, lateRow, h('p', { class: 'st-hint' }, t('strategy.props.standard')), h('div', { class: 'st-form-foot' }, reset, keep, inputs));

  const put = (props: StrategyProps | undefined): void => {
    if (!ctx) return;
    save.cancel();
    if (script) form?.set({ ...script, ...props });
    state(props);
    store(ctx.s, props);
  };
  const save = debounce(store, 450);
  const state = (props: StrategyProps | undefined): void => {
    const n = Object.keys(props ?? {}).length;
    reset.disabled = n === 0;
    note.textContent = n === 0 ? t('strategy.props.same') : t('strategy.props.changed', { n });
    if (!ctx) return;
    const id = indicatorsOf(ctx.s.c)?.get(ctx.s.key)?.id ?? '';
    keep.disabled = !id || deepEqual(defaultProps(id), props);
  };

  /** An alert keeps the settings it was made with; the user is told when those are not the report's any more. */
  const instance = (): IndicatorInstance | undefined => (ctx ? indicatorsOf(ctx.s.c)?.get(ctx.s.key) : undefined);
  const drawAlerts = (): void => {
    const i = instance();
    const n = i && ctx ? staleAlerts(alerts.list, i, ctx.s.c.symbol).length : 0;
    lateRow.hidden = n === 0;
    late.textContent = t('strategy.props.alerts', { n });
  };
  const giveAlerts = async (): Promise<void> => {
    save.flush();
    const i = instance();
    if (!i || !ctx) return;
    follow.disabled = true;
    try {
      for (const a of staleAlerts(alerts.list, i, ctx.s.c.symbol)) await alerts.patch(a.id, { conditions: withProps(a.conditions, i) });
    } catch (err) {
      toast({ title: (err as Error).message, kind: 'error' });
    }
    follow.disabled = false;
    drawAlerts();
  };
  const off = alerts.events.on('changed', drawAlerts);

  return {
    el,
    update(next) {
      ctx = next;
      const r = tester.report(next.s);
      if (!r) return;
      const props = indicatorsOf(next.s.c)?.get(next.s.key)?.strategy;
      const now = JSON.stringify([next.s.c.id, next.s.key, r.script]);
      // While the user types, the report of the value before arrives: the form keeps what is typed.
      const busy = holder.contains(document.activeElement) && now === about;
      if (now !== about || !form) {
        about = now;
        script = r.script;
        form = buildForm(propertySpecs(script), { ...script, ...props }, (v) => {
          if (!ctx || !script) return;
          const changed = changedProps(script, v);
          state(changed);
          save(ctx.s, changed);
        });
        holder.replaceChildren(form.el);
      } else if (!busy) form.set({ ...r.script, ...props });
      if (!busy) state(props);
      drawAlerts();
    },
    destroy() {
      off();
      save.flush();
    },
  };
}
