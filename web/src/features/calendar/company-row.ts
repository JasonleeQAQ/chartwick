import { commands } from '../../core/commands';
import { shortSymbol } from '../../core/format';
import { t } from '../../core/i18n';
import { isAbort } from '../../net/api';
import { menuTarget } from '../../ui/contextmenu';
import { h, type Child } from '../../ui/dom';
import type { CalendarState } from './api';
import type { CompanyData } from './menus';
import { Again, pause } from './parts';

/** A figure of a row: the column it stands in, what it says, and a class for its colour */
export type Cell = [column: string, text: Child, cls?: string];

interface RowOf {
  id: string;
  symbol: string;
  name: string;
  cells: Cell[];
  /** What stands in front of the name, usually a date */
  lead?: Child[];
  /** After the name */
  tags?: Child[];
  data: Omit<CompanyData, 'symbol' | 'text'> & { text: Array<string | false | undefined> };
  cls: string;
}

/** A row about a company: a click opens its chart, the menu has the rest. */
export function companyRow(r: RowOf): HTMLElement {
  const open = (): void => void commands.run('markets.chart', { symbol: r.symbol });
  const code = shortSymbol(r.symbol);
  const el = h(
    'div',
    { class: `cal-row ${r.cls}`, role: 'row', tabIndex: 0, data: { id: r.id, symbol: r.symbol }, on: { click: open, keydown: (ev) => ev.key === 'Enter' && ev.target === el && open() } },
    r.lead && h('span', { class: 'cal-cell date', role: 'cell' }, r.lead),
    h('span', { class: 'cal-cell who', role: 'cell' }, h('b', null, code), h('span', null, r.name), r.tags),
    r.cells.map(([c, text, cls = '']) => h('span', { class: `cal-cell num ${c} ${cls}`, role: 'cell', data: { label: t(`cal.col.${c}`) } }, text)),
  );
  menuTarget(el, () => ({ target: 'calendar.company', title: [code, r.name].filter(Boolean).join(' · '), data: { ...r.data, symbol: r.symbol, text: [code, r.name, ...r.data.text].filter(Boolean).join(' · ') } satisfies CompanyData }));
  return el;
}

export const companyHead = (cls: string, columns: readonly string[], lead = true): HTMLElement =>
  h('div', { class: `cal-row ${cls} cal-head`, role: 'row' }, lead && h('span', { class: 'cal-cell date', role: 'columnheader' }, t('cal.col.date')), h('span', { class: 'cal-cell who', role: 'columnheader' }, t('cal.col.company')), columns.map((c) => h('span', { class: `cal-cell num ${c}`, role: 'columnheader' }, t(`cal.col.${c}`))));

/** An answer of the server that is asked for again as long as somebody looks */
export class Feed<R extends CalendarState> {
  last: R | null = null;
  /** Why it could not be read, '' for nothing wrong */
  failed = '';
  private asking: AbortController | null = null;
  private readonly again = new Again(() => this.load());

  constructor(
    private readonly ask: (signal: AbortSignal) => Promise<R>,
    private readonly changed: () => void,
  ) {}

  load(): void {
    this.asking?.abort();
    const own = (this.asking = new AbortController());
    this.ask(own.signal).then(
      (r) => {
        if (own.signal.aborted) return;
        this.failed = '';
        this.last = r;
        this.changed();
        this.again.in(pause(r));
      },
      (err: Error) => {
        if (own.signal.aborted || isAbort(err)) return;
        this.failed = t('cal.failed', { error: err.message });
        this.changed();
        this.again.in(60_000);
      },
    );
  }

  soon(ms: number): void {
    this.again.in(ms);
  }

  /** What was asked for is another thing now. */
  clear(): void {
    this.last = null;
    this.failed = '';
  }

  destroy(): void {
    this.again.destroy();
    this.asking?.abort();
  }
}
