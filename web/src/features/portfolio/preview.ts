import { t } from '../../core/i18n';
import { h } from '../../ui/dom';
import { exact, priceText, typeText } from './text';
import type { Tx } from './types';

/** Lines that are shown; the rest is counted */
const SHOWN = 200;

/** What is about to be entered, as a table; with the lines of a file where it comes from one */
export function previewOf(list: ReadonlyArray<{ line?: number; tx: Tx }>): HTMLElement {
  const lines = list.some((e) => e.line !== undefined);
  const heads: Array<[string, boolean]> = [...(lines ? [['line', false] as [string, boolean]] : []), ['date', false], ['type', false], ['symbol', false], ['quantity', true], ['price', true], ['amount', true], ['fee', true], ['note', false]];
  return h(
    'div',
    { class: 'pf-import-table', tabIndex: 0 },
    h(
      'table',
      { class: 'table' },
      h('thead', null, h('tr', null, heads.map(([id, right]) => h('th', { scope: 'col', class: right ? 'right' : 'left' }, t(`pf.col.${id}`))))),
      h(
        'tbody',
        null,
        list.slice(0, SHOWN).map(({ line, tx: x }) =>
          h('tr', null, lines && h('td', { class: 'muted' }, line), h('td', null, x.date), h('td', null, typeText(x.type)), h('td', null, x.symbol ?? ''), h('td', { class: 'right' }, x.qty ? exact(x.qty) : (x.ratio ?? '')), h('td', { class: 'right' }, x.price ? priceText(Number(x.price)) : ''), h('td', { class: 'right' }, x.amount ? exact(x.amount) : ''), h('td', { class: 'right' }, x.fee ? exact(x.fee) : ''), h('td', { class: 'pf-cut' }, x.note ?? '')),
        ),
        list.length > SHOWN && h('tr', null, h('td', { colSpan: heads.length, class: 'muted' }, t('pf.import.more', { n: list.length - SHOWN }))),
      ),
    ),
  );
}
