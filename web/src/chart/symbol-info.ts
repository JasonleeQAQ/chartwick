import { shortSymbol } from '../core/format';
import { t } from '../core/i18n';
import { getSeriesInfo, getSymbolInfo } from '../net/api';
import type { SymbolInfo } from '../net/types';
import { openDialog } from '../ui/dialog';
import { h } from '../ui/dom';
import { tradesText } from './lateness';

const known = (key: string, fallback: string): string => (t(key) === key ? fallback : t(key));

export function infoRows(i: SymbolInfo): Array<[string, string]> {
  const spans = (list: Array<[string, string]> | undefined): string => (list ?? []).map(([a, b]) => `${a}–${b}`).join(', ');
  const delay =
    i.delay === 'realtime' ? t('info.realtime') : typeof i.delay === 'number' ? t('info.minutes', { n: i.delay }) : i.delay ? t('info.unknown') : '';
  const rows: Array<[string, string]> = [
    ['info.symbol', i.symbol],
    ['info.exchange', i.exchange ?? ''],
    ['info.kind', i.kind ? known(`kind.${i.kind}`, i.kind) : ''],
    ['info.currency', i.currency ?? ''],
    ['info.zone', i.timezone ?? ''],
    ['info.regular', i.hours?.allDay ? t('info.allDay') : spans(i.hours?.regular)],
    ['info.extended', spans(i.hours?.extended)],
    ['info.tick', i.tick ? String(i.tick) : ''],
    ['info.source', i.source ?? ''],
    ['info.delay', delay],
    ['info.missing', i.missing === 'today' ? t('late.missingTip') : ''],
    ['info.trades', tradesText(i)],
  ];
  return rows.filter(([, v]) => v);
}

export async function openSymbolInfo(symbol: string, tf = ''): Promise<void> {
  const list = h('dl', { class: 'info-list' }, h('dd', { class: 'muted' }, t('common.loading')));
  const dlg = openDialog({ title: shortSymbol(symbol), className: 'dialog-small', body: h('div', { class: 'dialog-body' }, list) });
  try {
    const i = await (tf ? getSeriesInfo(symbol, tf) : getSymbolInfo(symbol));
    dlg.el.querySelector('.dialog-title')?.replaceChildren(i.name || shortSymbol(symbol));
    list.replaceChildren(...infoRows(i).flatMap(([k, v]) => [h('dt', null, t(k)), h('dd', null, v)]));
  } catch (err) {
    list.replaceChildren(h('dd', { class: 'error' }, t('common.failed', { error: (err as Error).message })));
  }
}
