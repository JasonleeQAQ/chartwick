import { t } from '../../core/i18n';
import { button, openDialog } from '../../ui/dialog';
import { h } from '../../ui/dom';
import { createTable } from '../../ui/table';
import { attempt } from './actions';
import { csvTime, saveText, toCsv } from './csv';
import './panel.css';
import './paper.css';
import { paper } from './service';
import { equityCurve, statsTable } from './stats';
import { positionColumns, tradeColumns } from './tables';
import type { PaperAccount } from './types';

/** What the trades of a replay came to. True when the replay may end. */
export async function showResult(a: PaperAccount): Promise<boolean> {
  const x = await attempt(paper.history(a));
  if (!x) return true;
  return new Promise((resolve) => {
    let end = false;
    const cols = tradeColumns(() => a);
    const now = paper.figures(a);
    const stats = statsTable(a, x, now.unrealized);
    const held = Object.values(a.positions);
    const open = held.length > 0 ? h('div', { class: 'paper-open' }, h('h3', null, t('paper.result.open')), createTable({ columns: positionColumns(() => a, () => null).filter((c) => c.title && !c.extra), rows: held, key: (p) => p.symbol }).el) : null;
    const save = (): void => {
      const c = cols.filter((k) => k.csv);
      const trades = toCsv(c.map((k) => t(k.title)), x.trades.map((r) => c.map((k) => k.csv?.(r) ?? null)));
      const figures = [...stats.querySelectorAll('tbody tr')].map((r) => [...r.children].map((d) => d.textContent ?? ''));
      saveText(`replay-${csvTime(Date.now() / 1000).slice(0, 10)}.csv`, trades + toCsv(['', t('paper.stats.all'), t('paper.long'), t('paper.short')], figures).slice(1));
    };
    const dlg = openDialog({
      title: t('paper.result.title'),
      className: 'paper-result',
      body: h('div', { class: 'dialog-body' }, equityCurve(a, x.equity, now.equity), stats, open, createTable({ columns: cols, rows: x.trades, key: (r) => String(r.id), empty: t('paper.none.history') }).el),
      footer: [
        button(t('paper.export'), save),
        h('span', { class: 'spacer' }),
        button(t('common.cancel'), () => dlg.close()),
        button(
          t('paper.result.end'),
          () => {
            end = true;
            dlg.close();
          },
          'primary',
        ),
      ],
      onClose: () => resolve(end),
    });
  });
}
