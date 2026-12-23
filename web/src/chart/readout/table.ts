import { formatPct, formatPrice, formatVolume } from '../../core/format';
import { t } from '../../core/i18n';
import { button, openDialog } from '../../ui/dialog';
import { h } from '../../ui/dom';
import { chartTitle } from '../commands';
import type { ChartController } from '../controller';
import { openExport } from './csv';
import './messages';
import './readout.css';
import { sheet } from './rows';

const STEP = 200;

/** Bars and values as a table, newest on top; more rows come with scrolling. */
export function openTableView(c: ChartController): void {
  const names = sheet(c, 0, -1, 'unix').columns.slice(6);
  let to = c.data.length - 1;
  const body = h('tbody');
  const cell = (text: string, cls = 'right'): HTMLElement => h('td', { class: cls }, text);
  const more = (): void => {
    if (to < 0) return;
    const from = Math.max(0, to - STEP + 1);
    const { rows } = sheet(c, from, to, 'unix');
    for (let i = rows.length - 1; i >= 0; i--) {
      const [time, open, high, low, close, volume, ...values] = rows[i] as [number, number, number, number, number, number, ...Array<number | null>];
      const prev = c.data.bars[from + i - 1]?.close;
      const change = prev ? (close - prev) / prev : null;
      body.append(
        h('tr', null, [
          cell(c.formatTime(time), 'left'),
          ...[open, high, low, close].map((v) => cell(c.formatPrice(v))),
          cell(change === null ? '—' : formatPct(change), `right ${change === null ? '' : change < 0 ? 'down' : 'up'}`),
          cell(formatVolume(volume)),
          ...values.map((v) => cell(v === null ? '—' : formatPrice(v))),
        ]),
      );
    }
    to = from - 1;
  };
  const heads = ['read.time', 'read.open', 'read.high', 'read.low', 'read.close', 'read.change', 'read.volume'].map((k) => t(k));
  const wrap = h(
    'div',
    { class: 'table-wrap data-table', tabIndex: 0 },
    h('table', { class: 'table' }, h('thead', null, h('tr', null, [...heads, ...names].map((v, i) => h('th', { scope: 'col', class: i === 0 ? 'left' : 'right' }, v)))), body),
  );
  wrap.addEventListener('scroll', () => {
    if (wrap.scrollTop + wrap.clientHeight > wrap.scrollHeight - 400) more();
  });
  more();
  openDialog({
    title: `${t('cmd.table').replace('…', '')} · ${chartTitle(c)}`,
    className: 'table-dialog',
    body: wrap,
    footer: [h('span', { class: 'spacer' }), button(t('cmd.csv'), () => openExport(c))],
  });
  wrap.focus();
}
