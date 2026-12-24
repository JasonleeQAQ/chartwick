import { t } from '../../core/i18n';
import '../../panels/details/company-messages';
import '../../panels/details/messages';
import { facts } from '../../panels/watchlist/facts';
import '../../panels/watchlist/display-messages';
import { h, isPhone } from '../../ui/dom';
import { feed } from '../watchtable/feed';
import { dress, lookUp } from '../watchtable/known';
import '../watchtable/messages';
import { applies, TABLES } from '../watchtable/model';
import { nameColumn, valueColumn, type Column } from './columns';
import type { ColsId } from './desk';
import { wholeOf } from './sums';

export type FigureSet = Exclude<ColsId, 'position'>;

/** The figures of a table of the watchlist for what is held, beside what it is worth here */
export function figureColumns(set: FigureSet, cur: string): Column[] {
  const least = isPhone() ? 0 : Math.min(130, Math.round(800 / TABLES[set].length));
  return [
    nameColumn(),
    valueColumn(cur),
    ...TABLES[set].map((col): Column => {
      const tip = t(`wt.tip.${col.id}`);
      return {
        id: col.id,
        title: t(`wt.col.${col.id}`),
        tip: tip.startsWith('wt.tip') ? undefined : tip,
        width: Math.max(least, col.unit === 'date' || col.unit === 'grade' ? 104 : 92),
        align: 'right',
        value: (x) => col.of(lookUp(x.h.symbol)).v ?? null,
        cell: (x) => {
          const known = lookUp(x.h.symbol);
          const d = dress(col.of(known), col, known);
          return h('span', { class: d.tone, tip: d.tip || undefined }, d.text);
        },
        sum: (_, rows) => {
          const whole = wholeOf(col.id, rows, (x) => col.of(lookUp(x.h.symbol)).v);
          return whole && h('span', { tip: t(whole.n < whole.all ? 'pf.sum.whole.some' : 'pf.sum.whole', { n: whole.n, all: whole.all }) }, dress({ v: whole.v }, col).text);
        },
      };
    }),
  ];
}

/** Asks for what the table lacks, the first rows first; with null for nothing any more. */
export function wantFigures(set: FigureSet | null, symbols: readonly string[]): void {
  if (!set) return feed.want([]);
  const kinds = Array.from(new Set(TABLES[set].flatMap((c) => c.needs)));
  feed.want(symbols.flatMap((symbol) => kinds.filter((k) => applies(k, symbol, facts.get(symbol))).map((kind) => ({ kind, symbol, arg: kind === 'rating' ? '1D' : '' }))));
}
export const onFigures = (fn: () => void): (() => void) => feed.events.on('changed', fn);
