import { shortSymbol } from '../../core/format';
import { t } from '../../core/i18n';
import { button, openDialog } from '../../ui/dialog';
import { h, setText } from '../../ui/dom';
import { createExits } from './exits';
import { accountName, errorText } from './format';
import { signOf } from './math';
import './paper.css';
import { paper } from './service';
import type { Level, PaperAccount, Side } from './types';

/** TP and SL of a position. */
export function openProtect(a: PaperAccount, symbol: string, levels: Level[]): void {
  const p = a.positions[symbol];
  const f = a.facts[symbol];
  if (!p || !f) return;
  const side: Side = signOf('buy') * p.qty > 0 ? 'buy' : 'sell';
  const error = h('div', { class: 'form-error', role: 'alert', hidden: true });
  const exits = createExits({ levels, currency: a.currency, base: () => ({ side, entry: p.avg, facts: f }), qty: () => Math.abs(p.qty), onChange: () => undefined });
  const save = async (): Promise<void> => {
    const list = exits.levels().filter((l) => l.tp || l.sl || l.trail);
    try {
      await paper.protect(a, symbol, list);
      dlg.close();
    } catch (err) {
      setText(error, errorText(err));
      error.hidden = false;
    }
  };
  const dlg = openDialog({
    title: `${t('paper.protect.title')} · ${shortSymbol(symbol)}`,
    className: 'paper-ticket',
    clear: true,
    body: h('div', { class: 'dialog-body' }, h('div', { class: 'paper-badge' }, h('span', null, t('paper.title')), h('span', { class: 'muted' }, accountName(a))), exits.el, error),
    footer: [h('span', { class: 'spacer' }), button(t('common.cancel'), () => dlg.close()), button(t('common.apply'), () => void save(), 'primary')],
  });
}
