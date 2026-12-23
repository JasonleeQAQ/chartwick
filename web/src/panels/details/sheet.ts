import { h } from '../../ui/dom';
import type { Ctx, Item } from './block';

export interface Cell extends Partial<Item> {
  text: string;
  cls?: string;
}

/** A table of figures in the large view; each cell can be copied. The newest is where one looks first. */
export function sheet(c: Ctx, o: { heads: string[]; rows: Array<{ name: string; cells: Cell[] }>; newest?: 'right' }): HTMLElement {
  const wrap = h(
    'div',
    { class: 'dt-scroll dt-sheet' },
    h(
      'table',
      null,
      h('thead', null, h('tr', null, o.heads.map((x) => h('th', { scope: 'col' }, x)))),
      h(
        'tbody',
        null,
        o.rows.map((r) =>
          h(
            'tr',
            null,
            h('th', { scope: 'row' }, r.name),
            r.cells.map((x, i) => {
              const el = h('td', { class: x.cls ?? '' }, x.text);
              return x.text === '' || x.text === '—' ? el : c.item(el, () => ({ label: `${r.name} ${o.heads[i + 1]}`, value: x.text, ...(x.date ? { date: x.date } : {}) }));
            }),
          ),
        ),
      ),
    ),
  );
  if (o.newest) requestAnimationFrame(() => (wrap.scrollLeft = wrap.scrollWidth));
  return wrap;
}
