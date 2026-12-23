import { shortSymbol } from '../../core/format';
import { t } from '../../core/i18n';
import { button, openDialog } from '../../ui/dialog';
import { h } from '../../ui/dom';
import { saveFile } from '../../ui/download';
import { buildForm } from '../../ui/form';
import type { ChartController } from '../controller';
import './messages';
import { sheet, toCsv, type TimeFormat } from './rows';

export function saveCsv(c: ChartController, bars: 'visible' | 'all', time: TimeFormat): void {
  const { from, to } = bars === 'all' ? { from: 0, to: c.data.length - 1 } : c.visibleBars();
  saveFile(`${shortSymbol(c.symbol)}-${c.tf}.csv`, new Blob([toCsv(sheet(c, from, to, time))], { type: 'text/csv;charset=utf-8' }));
}

let last: { bars: 'visible' | 'all'; time: TimeFormat } = { bars: 'visible', time: 'iso' };

export function openExport(c: ChartController): void {
  const form = buildForm(
    [
      { kind: 'select', key: 'bars', label: 'csv.bars', choices: [{ value: 'visible', label: 'csv.visible' }, { value: 'all', label: 'csv.all' }] },
      { kind: 'select', key: 'time', label: 'csv.time', choices: [{ value: 'iso', label: 'csv.iso' }, { value: 'unix', label: 'csv.unix' }] },
    ],
    last,
    (v) => (last = v as typeof last),
  );
  const dlg = openDialog({
    title: t('csv.title'),
    className: 'csv-dialog',
    body: h('div', { class: 'dialog-body' }, form.el, h('p', { class: 'muted' }, t('csv.note'))),
    footer: [
      h('span', { class: 'spacer' }),
      button(t('common.cancel'), () => dlg.close()),
      button(t('csv.save'), () => {
        dlg.close();
        saveCsv(c, last.bars, last.time);
      }, 'primary'),
    ],
  });
}
