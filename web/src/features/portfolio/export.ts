import { t } from '../../core/i18n';
import { monthName } from '../../core/time';
import { toXlsx, XLSX_TYPE, type Cell, type SheetData } from '../../core/xlsx';
import { saveFile } from '../../ui/download';
import { writeCsv } from './csv';
import { byDay } from './model';
import { typeText } from './text';
import type { Portfolio, Report } from './types';

const nameOf = (p: Portfolio, what: string, ext: string): string => `${p.name.replace(/[^\p{L}\p{N} _-]+/gu, ' ').trim() || 'portfolio'} ${what}.${ext}`;
const number = (v: string | undefined): Cell => (v === undefined ? undefined : Number(v));

export const saveCsv = (list: ReadonlyArray<Portfolio>): void =>
  saveFile(list.length === 1 ? nameOf(list[0], t('pf.file.txs'), 'csv') : `${t('mkt.portfolio')}.csv`, new Blob([writeCsv(list)], { type: 'text/csv;charset=utf-8' }));

export function saveTable(p: Portfolio, what: string, text: string): void {
  saveFile(nameOf(p, what, 'csv'), new Blob([text], { type: 'text/csv;charset=utf-8' }));
}

/** Everything the page shows, as sheets of numbers */
export function sheetsOf(p: Portfolio, r: Report | null): SheetData[] {
  const c = (key: string): string => t(`pf.col.${key}`);
  const out: SheetData[] = [];
  if (r) {
    const aside = r.holdings.reduce((n, h) => n + (h.short && h.value !== null && Number(h.qty) > 0 ? 2 * h.cost : 0), 0);
    out.push({
      name: t('pf.tab.holdings'),
      heads: 1,
      rows: [
        [c('symbol'), c('name'), c('side'), c('quantity'), c('currency'), c('average'), c('last'), c('priceOn'), c('rate'), `${c('cost')} (${r.currency})`, `${c('value')} (${r.currency})`, `${c('open')} (${r.currency})`, `${c('realised')} (${r.currency})`, `${c('income')} (${r.currency})`, c('fee')],
        ...r.holdings.map((h): Cell[] => [h.symbol, h.name, t(h.short ? 'pf.side.short' : 'pf.side.long'), Number(h.qty), h.currency, h.average, h.price, h.priceOn, h.rate, h.cost, h.value === null || !h.short ? h.value : h.value - 2 * h.cost, h.value === null ? null : h.value - h.cost, h.realised, h.income, h.fees]),
        ...(r.cash ? [[t('pf.cash'), '', '', '', r.currency, '', '', '', '', '', r.free]] : []),
        ...(aside > 0 ? [[t('pf.head.aside'), '', '', '', r.currency, '', '', '', '', '', aside]] : []),
      ],
    });
    out.push({
      name: t('pf.tab.performance'),
      heads: 1,
      rows: [
        [t('pf.span'), t('pf.from'), t('pf.fig.return'), t('pf.fig.yearly'), t('pf.fig.money'), t('pf.fig.benchmark'), t('pf.fig.gain'), t('pf.fig.deviation'), t('pf.fig.sharpe'), t('pf.fig.sortino'), t('pf.fig.beta'), t('pf.fig.fall')],
        ...r.spans.map((s): Cell[] => [t(`pf.span.${s.id}`), s.from, s.return, s.yearly, s.money, s.benchmark, s.gain, s.deviation, s.sharpe, s.sortino ?? null, s.beta ?? null, s.fall?.depth]),
      ],
    });
    if (r.income?.length)
      out.push({
        name: t('pf.income'),
        heads: 1,
        rows: [[t('pf.year'), ...Array.from({ length: 12 }, (_, m) => monthName(m)), t('pf.year.total')], ...r.income.map((y): Cell[] => [y.year, ...y.months, y.total])],
      });
    out.push({
      name: t('pf.file.days'),
      heads: 1,
      rows: [[c('date'), `${c('value')} (${r.currency})`, t('pf.invested'), t('pf.plot.growth'), r.benchmark?.symbol ?? ''], ...r.series.t.map((d, i): Cell[] => [d, r.series.value[i], r.series.invested[i], r.series.growth[i], r.series.benchmark[i]])],
    });
  }
  out.push({
    name: t('pf.tab.transactions'),
    heads: 1,
    rows: [
      ['date', 'type', 'symbol', 'quantity', 'price', 'amount', 'fee', 'currency', 'rate', 'ratio', 'note'].map(c),
      ...p.txs.slice().sort(byDay).map((x): Cell[] => [x.date, typeText(x.type), x.symbol, number(x.qty), number(x.price), number(x.amount), number(x.fee), x.currency, number(x.rate), x.ratio, x.note]),
    ],
  });
  return out;
}

export const saveXlsx = (p: Portfolio, r: Report | null): void => saveFile(nameOf(p, t('mkt.portfolio'), 'xlsx'), new Blob([toXlsx(sheetsOf(p, r))], { type: XLSX_TYPE }));
