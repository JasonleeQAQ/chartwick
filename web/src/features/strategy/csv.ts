import { t } from '../../core/i18n';
import { figureOf, PERFORMANCE, RATIOS, SIDES, TRADE_FIGURES } from './figures';
import { tradeAt, tradeCount, type Trade } from './trades';
import type { StrategyConfig, StrategyDetail } from './types';

type Cell = string | number | null | undefined;

/** Text a spreadsheet would take for a formula gets an apostrophe in front. */
const harmless = (v: string): string => (/^[=+\-@\t\r]/.test(v) ? `'${v}` : v);

function cell(v: Cell): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : '';
  const text = harmless(v);
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}
/** With the mark that tells a spreadsheet it is UTF-8 */
export const toCsv = (rows: ReadonlyArray<readonly Cell[]>): string => `\ufeff${rows.map((r) => r.map(cell).join(',')).join('\r\n')}\r\n`;

const stamp = (sec: number): string => new Date(sec * 1000).toISOString().slice(0, 16).replace('T', ' ');

const TRADE_FIELDS: Array<[string, (x: Trade) => Cell]> = [
  ['no', (x) => x.no],
  ['side', (x) => t(x.side > 0 ? 'strategy.long' : 'strategy.short')],
  ['entryTime', (x) => stamp(x.entryT)],
  ['entrySignal', (x) => x.entrySignal],
  ['entryPrice', (x) => x.entry],
  ['exitTime', (x) => (x.open ? '' : stamp(x.exitT))],
  ['exitSignal', (x) => (x.open ? t('strategy.open.trade') : x.exitSignal)],
  ['exitPrice', (x) => (x.open ? null : x.exit)],
  ['qty', (x) => x.qty],
  ['pnl', (x) => x.pnl],
  ['pct', (x) => x.pct],
  ['cum', (x) => x.cum],
  ['cumPct', (x) => x.cumPct],
  ['up', (x) => x.up],
  ['upPct', (x) => x.upPct],
  ['down', (x) => x.down],
  ['downPct', (x) => x.downPct],
  ['fee', (x) => x.fee],
  ['bars', (x) => x.bars],
];

/** All columns, whichever of them the list shows. */
export function tradesCsv(d: StrategyDetail, list: readonly Trade[] = Array.from({ length: tradeCount(d.trades) }, (_, i) => tradeAt(d.trades, i))): string {
  const cur = d.config.currency;
  const title = (id: string): string => t(`strategy.csv.${id}`, { currency: cur });
  return toCsv([TRADE_FIELDS.map(([id]) => title(id)), ...list.map((x) => TRADE_FIELDS.map(([, of]) => of(x)))]);
}

const pasted = (v: Cell): string => (typeof v === 'string' ? harmless(v.replace(/[\t\r\n]+/g, ' ')) : String(v ?? ''));
/** One trade as text, tab between the fields, as spreadsheets paste it. */
export const tradeLine = (x: Trade): string => TRADE_FIELDS.map(([, of]) => pasted(of(x))).join('\t');
export const tradeHead = (d: StrategyDetail): string => TRADE_FIELDS.map(([id]) => t(`strategy.csv.${id}`, { currency: d.config.currency })).join('\t');

/** What was tested, how, and every figure. */
export function reportCsv(d: StrategyDetail): string {
  const seen = new Set<string>();
  const rows: Cell[][] = [
    [t('strategy.strategy'), d.title],
    [t('strategy.csv.symbol'), d.symbol, d.tf],
    [t('strategy.from'), stamp(d.range.from)],
    [t('strategy.to'), stamp(d.range.to)],
    [t('strategy.col.bars'), d.range.bars],
    [t('strategy.simulated')],
    [],
    [t('strategy.tab.properties')],
    ...(Object.keys(d.config) as Array<keyof StrategyConfig>).map((k): Cell[] => [t(`strategy.prop.${k}`), String(d.config[k])]),
    [],
    ['', ...SIDES.flatMap((s) => [`${t(`strategy.${s}`)} (${d.config.currency})`, '%'])],
  ];
  for (const g of [...PERFORMANCE, ...TRADE_FIGURES, ...RATIOS]) {
    // Names such as "Average length" say of what only by the group they stand in.
    if (g.rows.some((row) => !seen.has(row.key))) rows.push([], [t(g.title)]);
    for (const row of g.rows) {
      if (seen.has(row.key)) continue;
      seen.add(row.key);
      rows.push([
        t(`strategy.fig.${row.key}`),
        ...SIDES.flatMap((s): Cell[] => {
          const f = figureOf(d, row, s);
          return row.kind === 'percent' ? [null, f?.value] : [f?.value, f?.pct];
        }),
      ]);
    }
  }
  return toCsv(rows);
}
