import { commands } from '../../core/commands';
import { shortSymbol } from '../../core/format';
import { t } from '../../core/i18n';
import { button, openDialog } from '../../ui/dialog';
import { h, setText } from '../../ui/dom';
import { icon } from '../../ui/icons';
import { toast } from '../../ui/toast';
import { symbolsOf } from './model';
import './portfolio.css';
import { portfolios } from './store';
import './page-messages';
import { CASH, CURRENCIES, MOST_PORTFOLIOS, MOST_SYMBOLS, MOST_TXS, NAME_LENGTH, type Cash, type Meta, type Portfolio, type Tx } from './types';

export const DEFAULT_BENCHMARK = 'TVC:SPX';

/** A name that no other one has */
export function freeName(wanted = t('pf.name.first')): string {
  const names = new Set(portfolios.list().map((p) => p.data.name));
  let name = wanted;
  for (let n = 2; names.has(name); n++) name = `${wanted} ${n}`.slice(0, NAME_LENGTH);
  return name;
}
export const blank = (more: Partial<Portfolio> = {}): Portfolio => ({ name: freeName(), currency: 'USD', benchmark: DEFAULT_BENCHMARK, cash: 'auto', riskFree: 0, createdAt: Math.floor(Date.now() / 1000), txs: [], ...more });

/** Whether there is room for one more; says so when there is none */
export function mayCreate(n = 1): boolean {
  if (portfolios.list().length + n <= MOST_PORTFOLIOS) return true;
  toast({ title: t('pf.full', { n: MOST_PORTFOLIOS }), kind: 'error', keep: false });
  return false;
}

/** Why there is no room for these in a portfolio, or in a new one; '' when there is */
export function noRoom(have: Portfolio | undefined, txs: readonly Tx[]): string {
  if ((have?.txs.length ?? 0) + txs.length > MOST_TXS) return t('pf.import.full', { n: MOST_TXS });
  return new Set([...(have ? symbolsOf(have) : []), ...symbolsOf({ txs: [...txs] })]).size > MOST_SYMBOLS ? t('pf.import.symbols', { n: MOST_SYMBOLS }) : '';
}

/** Name, currency, benchmark and what is counted; of a new one without `id` */
export function openSettings(id: string | undefined, done?: (id: string) => void): void {
  const now = id === undefined ? blank() : portfolios.get(id);
  if (!now || (id === undefined && !mayCreate())) return;
  let { benchmark } = now;
  const name = h('input', { type: 'text', class: 'field', maxLength: NAME_LENGTH, value: now.name, required: true, data: { autofocus: '', field: 'name' } });
  const currency = h('select', { class: 'field', data: { field: 'currency' } }, CURRENCIES.map((c) => h('option', { value: c, selected: c === now.currency }, c)));
  const cash = h('select', { class: 'field', data: { field: 'cash' } }, CASH.map((c) => h('option', { value: c, selected: c === now.cash }, t(`pf.cash.${c}`))));
  const riskFree = h('input', { type: 'number', class: 'field', value: String(now.riskFree), min: '-100', max: '100', step: '0.01', data: { field: 'riskFree' } });
  const mark = h('span', { class: 'pf-form-symbol' });
  const none = h('button', { type: 'button', class: 'icon-btn sm', tip: t('pf.benchmark.none'), data: { act: 'no-benchmark' }, on: { click: () => setBenchmark('') } }, icon('x'));
  const setBenchmark = (s: string): void => {
    benchmark = s;
    setText(mark, shortSymbol(s) || t('pf.benchmark.none'));
    none.hidden = s === '';
  };
  setBenchmark(benchmark);
  const pick = h('button', { type: 'button', class: 'field pf-pick', data: { field: 'benchmark' }, on: { click: () => commands.run('symbol.search', { onPick: setBenchmark }) } }, mark, icon('search'));
  const warn = h('p', { class: 'muted', hidden: true }, t('pf.currency.rates'));
  currency.addEventListener('change', () => (warn.hidden = currency.value === now.currency || !now.txs.some((x) => x.rate)));
  const row = (label: string, ...inner: HTMLElement[]): HTMLElement => h(inner[0] instanceof HTMLSpanElement ? 'div' : 'label', { class: 'stack-field' }, h('span', null, label), ...inner);
  const submit = (ev: Event): void => {
    ev.preventDefault();
    const meta: Partial<Meta> = { name: name.value.trim() || now.name, currency: currency.value, benchmark, cash: cash.value as Cash, riskFree: Math.max(-100, Math.min(100, Number(riskFree.value) || 0)) };
    dlg.close();
    if (id === undefined) return done?.(portfolios.create({ ...now, ...meta }));
    const patch = Object.fromEntries(Object.entries(meta).filter(([k, v]) => now[k as keyof Meta] !== v));
    if (Object.keys(patch).length > 0) portfolios.change(id, [{ op: 'meta', patch }], t('pf.undo.settings', { name: now.name }));
    done?.(id);
  };
  const dlg = openDialog({
    title: t(id === undefined ? 'pf.new.title' : 'pf.settings.title'),
    className: 'dialog-small pf-settings',
    body: h(
      'form',
      { class: 'dialog-form', on: { submit } },
      h('div', { class: 'dialog-body' }, row(t('pf.f.name'), name), row(t('pf.f.base'), currency, warn), row(t('pf.f.benchmark'), h('span', { class: 'pf-with' }, pick, none)), row(t('pf.f.cash'), cash, h('p', { class: 'muted' }, t('pf.cash.why'))), row(t('pf.f.riskFree'), riskFree)),
      h('div', { class: 'dialog-foot' }, h('span', { class: 'spacer' }), button(t('common.cancel'), () => dlg.close()), h('button', { type: 'submit', class: 'btn primary' }, t(id === undefined ? 'pf.create' : 'common.save'))),
    ),
  });
}
