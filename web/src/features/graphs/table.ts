import { commands } from '../../core/commands';
import { t } from '../../core/i18n';
import { menuTarget } from '../../ui/contextmenu';
import { h } from '../../ui/dom';
import { quarterText } from '../../panels/details/columns';
import { dateText } from '../calendar/week';
import { tone } from '../strategy/format';
import { changeText, growthText, lookOf, titleOf, valueText } from './look';
import type { Line, Summary } from './model';
import { sample } from './sample';
import type { GraphView } from './state';

export interface TableRow {
  line: Line;
  sum: Summary;
}
/** What the menu on a chip or a row of the table is about */
export interface GraphItem {
  symbol?: string;
  figure?: string;
  /** Of a row: the value it shows */
  value?: string;
}

export const whenText = (l: Line, day: string): string => (l.reported ? quarterText(day) : dateText(day, 0));

/** Each line with its newest value and how it has changed; the box takes it out of the picture. */
export function table(v: GraphView, rows: readonly TableRow[]): HTMLElement {
  const head = ['gr.line', 'gr.last', 'gr.of', 'gr.year', 'gr.range', 'gr.pace'];
  return h(
    'div',
    { class: 'gr-table' },
    h(
      'table',
      null,
      h('thead', null, h('tr', null, h('th', { scope: 'col', 'aria-label': t('gr.hide') }), head.map((x) => h('th', { scope: 'col' }, t(x))))),
      h(
        'tbody',
        null,
        rows.map(({ line, sum }) => {
          const name = titleOf(line);
          const on = !v.hidden.includes(line.key);
          const value = sum.last?.value ?? null;
          const text = value === null ? '—' : valueText(line, value);
          const box = h('input', { type: 'checkbox', checked: on, 'aria-label': t('gr.hide.of', { name }), on: { change: () => commands.run('graphs.line', line.key) } });
          const cell = (n: number | null, say: string): HTMLElement => h('td', { class: tone(n) }, say);
          const tr = h(
            'tr',
            { class: on ? '' : 'off', data: { key: line.key } },
            h('td', null, box),
            h('th', { scope: 'row' }, sample(lookOf(v, line)), name),
            h('td', { data: { col: 'last' } }, text),
            h('td', { class: 'gr-muted' }, sum.last ? whenText(line, sum.last.day) : ''),
            cell(sum.year, changeText(line.kind, sum.year)),
            cell(sum.range, changeText(line.kind, sum.range)),
            cell(sum.pace, growthText(sum.pace)),
          );
          menuTarget(tr, () => ({ target: 'graphs.item', title: name, data: { symbol: line.symbol, figure: line.figure, value: value === null ? undefined : text } satisfies GraphItem }));
          return tr;
        }),
      ),
    ),
  );
}
