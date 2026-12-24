import { formatLocal } from '../../core/time';
import { t } from '../../core/i18n';
import { button, confirmDialog, openDialog } from '../../ui/dialog';
import { h } from '../../ui/dom';
import type { OptionSpec, Values } from '../../ui/options';
import { openSettingsDialog } from '../../ui/settings-dialog';
import { attempt } from './actions';
import { accountName, money } from './format';
import { paper } from './service';
import type { AccountInput, AccountSettings, AssetClass, PaperAccount } from './types';

const CLASSES: readonly AssetClass[] = ['stock', 'future', 'index', 'fx', 'crypto'];
const DEFAULTS: Values = {
  name: '',
  currency: 'USD',
  start: 100_000,
  leverage: { stock: 2, future: 20, index: 20, fx: 50, crypto: 5 },
  commission: { type: 'percent', value: 0 },
  slippage: 0,
  extended: false,
  dividendTax: 0,
  goal: { on: false, profit: 10, loss: 5 },
};

/** A replay has no dividends: its bars are gone through in an hour. */
const ruleSpecs = (replay = false): OptionSpec[] => [
  { kind: 'number', key: 'commission.value', label: 'paper.commission', group: 'paper.account.rules', min: 0, max: 1_000_000 },
  { kind: 'select', key: 'commission.type', label: 'paper.commission', inline: true, choices: (['percent', 'unit', 'order'] as const).map((value) => ({ value, label: `paper.commission.${value}` })) },
  { kind: 'number', key: 'slippage', label: 'paper.slippage', tooltip: 'paper.slippage.tip', min: 0, max: 1000 },
  { kind: 'bool', key: 'extended', label: 'paper.extended' },
  ...(replay ? [] : [{ kind: 'number', key: 'dividendTax', label: 'paper.dividendTax', tooltip: 'paper.dividendTax.tip', min: 0, max: 100 } satisfies OptionSpec]),
  ...CLASSES.map((c): OptionSpec => ({ kind: 'number', key: `leverage.${c}`, label: `paper.class.${c}`, group: 'paper.account.leverage', min: 1, max: 500, unit: ': 1' })),
  { kind: 'bool', key: 'goal.on', label: 'paper.goal.on', group: 'paper.goal' },
  { kind: 'number', key: 'goal.profit', label: 'paper.goal.profit', min: 0.1, max: 1000, disabled: (v) => !(v.goal as { on?: boolean }).on },
  { kind: 'number', key: 'goal.loss', label: 'paper.goal.loss', min: 0.1, max: 100, disabled: (v) => !(v.goal as { on?: boolean }).on },
];
const nameSpec: OptionSpec = { kind: 'text', key: 'name', label: 'paper.account.name', maxLength: 60 };
const balanceSpecs = (): OptionSpec[] => [
  { kind: 'number', key: 'start', label: 'paper.account.start', min: 1, max: 1e12 },
  { kind: 'select', key: 'currency', label: 'paper.account.currency', choices: paper.currencies.map((c) => ({ value: c, label: c })) },
];

const settingsOf = (v: Values): AccountSettings => {
  const { on, ...goal } = v.goal as { on: boolean; profit: number; loss: number };
  return {
    leverage: v.leverage as AccountSettings['leverage'],
    commission: v.commission as AccountSettings['commission'],
    slippage: Number(v.slippage) || 0,
    extended: Boolean(v.extended),
    ...(Number(v.dividendTax) > 0 ? { dividendTax: Number(v.dividendTax) } : {}),
    ...(on ? { goal } : {}),
  };
};
const valuesOf = (a: PaperAccount): Values => ({
  ...DEFAULTS,
  ...a.settings,
  name: accountName(a),
  currency: a.currency,
  start: a.start,
  goal: { ...(DEFAULTS.goal as object), ...a.settings.goal, on: Boolean(a.settings.goal) },
});
/** The name the front end gives an account is not stored: it follows the language. */
const nameOf = (v: Values, a?: PaperAccount): string => (a && !a.name && v.name === accountName(a) ? '' : String(v.name ?? '').trim());

export function newAccount(): void {
  const n = paper.list().length + 1;
  openSettingsDialog({
    title: t('paper.account.new').replace('…', ''),
    className: 'paper-account-dialog',
    tabs: [{ id: 'account', title: 'paper.tab.account', specs: [nameSpec, ...balanceSpecs(), ...ruleSpecs()] }],
    values: { ...DEFAULTS, name: `${t('paper.firstAccount')} ${n}` },
    defaults: DEFAULTS,
    onOk: (v) => void attempt(paper.create({ name: nameOf(v), currency: String(v.currency), start: Number(v.start), settings: settingsOf(v) })),
  });
}

export function editAccount(a: PaperAccount): void {
  openSettingsDialog({
    title: `${t('paper.account.edit').replace('…', '')} · ${accountName(a)}`,
    className: 'paper-account-dialog',
    tabs: [{ id: 'account', title: 'paper.tab.account', specs: [nameSpec, ...ruleSpecs(a.kind === 'replay')] }],
    values: valuesOf(a),
    defaults: { ...DEFAULTS, name: accountName(a) },
    onOk: (v) => void attempt(paper.patch(a.id, { name: nameOf(v, a), settings: settingsOf(v) })),
  });
}

export async function resetAccount(a: PaperAccount): Promise<void> {
  const { openSettingsDialog } = await import('../../ui/settings-dialog');
  const values = valuesOf(a);
  const dlg = openSettingsDialog({
    title: `${t('paper.account.reset').replace('…', '')} · ${accountName(a)}`,
    className: 'paper-account-dialog',
    tabs: [{ id: 'account', title: 'paper.tab.account', specs: balanceSpecs() }],
    values,
    defaults: { ...values, start: 100_000, currency: 'USD' },
    onOk: (v) => {
      const input: AccountInput = { start: Number(v.start), currency: String(v.currency) };
      void attempt(paper.reset(a.id, input));
    },
  });
  dlg.el.querySelector('.settings-pane')?.prepend(h('p', { class: 'paper-warning' }, t('paper.account.reset.ask')));
}

export async function deleteAccount(a: PaperAccount): Promise<void> {
  const ok = await confirmDialog({ title: t('paper.account.delete').replace('…', ''), message: t('paper.account.delete.ask', { name: accountName(a) }), confirm: t('common.delete'), danger: true });
  if (ok) await attempt(paper.remove(a.id));
}

export async function openBackups(): Promise<void> {
  const list = await attempt(paper.backups());
  if (!list) return;
  const dlg = openDialog({
    title: t('paper.account.backups').replace('…', ''),
    className: 'dialog-small',
    body: h(
      'div',
      { class: 'dialog-body' },
      list.length === 0
        ? h('p', { class: 'muted' }, t('paper.backups.none'))
        : list.map((b) =>
            h(
              'div',
              { class: 'paper-backup' },
              h('div', null, h('b', null, b.name || t('paper.firstAccount')), h('div', { class: 'muted' }, `${formatLocal(b.time)} · ${t('paper.backups.row', { trades: b.trades, balance: money(b.balance, b.currency) })}`)),
              button(t('paper.backups.restore'), () => {
                dlg.close();
                void attempt(paper.restore(b.file));
              }),
            ),
          ),
    ),
  });
}
