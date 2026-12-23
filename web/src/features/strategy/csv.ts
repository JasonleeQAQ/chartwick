import { t } from '../../core/i18n';
import type { Cell as XlsxCell, SheetData } from '../../core/xlsx';
import { figureOf, PERFORMANCE, RATIOS, SIDES, TRADE_FIGURES, type FigureGroup } from './figures';
import { tradeAt, tradeCount, type Trade } from './trades';
import type { StrategyConfig, StrategyDetail } from './types';

type Cell = Exclude<XlsxCell, boolean>;

/** Text a spreadsheet would take for a formula gets an apostrophe in front. */
const harmless = (v: string): string => (/^[=+\-@\t\r]/.test(v) ? `'${v}` : v);

function cell(v: Cell): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : '';
  const text = typeof v === 'object' ? stamp(v.time) : harmless(v);
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}
/** With the mark that tells a spreadsheet it is UTF-8 */
export const toCsv = (rows: ReadonlyArray<readonly Cell[]>): string => `\ufeff${rows.map((r) => r.map(cell).join(',')).join('\r\n')}\r\n`;

const stamp = (sec: number): string => new Date(sec * 1000).toISOString().slice(0, 16).replace('T', ' ');

const TRADE_FIELDS: Array<[string, (x: Trade) => Cell]> = [
  ['no', (x) => x.no],
  ['side', (x) => t(x.side > 0 ? 'strategy.long' : 'strategy.short')],
  ['entryTime', (x) => ({ time: x.entryT })],
  ['entrySignal', (x) => x.entrySignal],
  ['entryPrice', (x) => x.entry],
  ['exitTime', (x) => (x.open ? '' : { time: x.exitT })],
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

const everyTrade = (d: StrategyDetail): Trade[] => Array.from({ length: tradeCount(d.trades) }, (_, i) => tradeAt(d.trades, i));
/** All columns, whichever of them the list shows. */
const tradeRows = (d: StrategyDetail, list: readonly Trade[]): Cell[][] => [TRADE_FIELDS.map(([id]) => t(`strategy.csv.${id}`, { currency: d.config.currency })), ...list.map((x) => TRADE_FIELDS.map(([, of]) => of(x)))];
export const tradesCsv = (d: StrategyDetail, list: readonly Trade[] = everyTrade(d)): string => toCsv(tradeRows(d, list));

const pasted = (v: Cell): string => (typeof v === 'string' ? harmless(v.replace(/[\t\r\n]+/g, ' ')) : typeof v === 'object' && v ? stamp(v.time) : String(v ?? ''));
/** One trade as text, tab between the fields, as spreadsheets paste it. */
export const tradeLine = (x: Trade): string => TRADE_FIELDS.map(([, of]) => pasted(of(x))).join('\t');
export const tradeHead = (d: StrategyDetail): string => TRADE_FIELDS.map(([id]) => t(`strategy.csv.${id}`, { currency: d.config.currency })).join('\t');

/** What was tested */
const aboutRows = (d: StrategyDetail): Cell[][] => [
  [t('strategy.strategy'), d.title],
  [t('strategy.csv.symbol'), d.symbol, d.tf],
  [t('strategy.from'), { time: d.range.from }],
  [t('strategy.to'), { time: d.range.to }],
  [t('strategy.col.bars'), d.range.bars],
  [t('strategy.simulated')],
];
const propertyRows = (d: StrategyDetail, show: (v: StrategyConfig[keyof StrategyConfig]) => Cell): Cell[][] =>
  (Object.keys(d.config) as Array<keyof StrategyConfig>).map((k) => [t(`strategy.prop.${k}`), show(d.config[k])]);
const sideHeads = (d: StrategyDetail): Cell[] => ['', ...SIDES.flatMap((s) => [`${t(`strategy.${s}`)} (${d.config.currency})`, '%'])];

/** The figures of some groups; each figure once, whichever group has it first. */
function figureRows(d: StrategyDetail, groups: readonly FigureGroup[], seen = new Set<string>()): Cell[][] {
  const rows: Cell[][] = [];
  for (const g of groups) {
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
  return rows;
}

/** What was tested, how, and every figure. */
export const reportCsv = (d: StrategyDetail): string =>
  toCsv([...aboutRows(d), [], [t('strategy.tab.properties')], ...propertyRows(d, String), [], sideHeads(d), ...figureRows(d, [...PERFORMANCE, ...TRADE_FIGURES, ...RATIOS])]);

/** The same as the sheets of one file, and the trades. */
export function reportSheets(d: StrategyDetail): SheetData[] {
  const figures = (tab: string, groups: readonly FigureGroup[]): SheetData => ({ name: t(`strategy.tab.${tab}`), heads: 1, rows: [sideHeads(d), ...figureRows(d, groups)] });
  return [
    { name: t('strategy.tab.overview'), rows: aboutRows(d) },
    figures('performance', PERFORMANCE),
    figures('analysis', TRADE_FIGURES),
    figures('ratios', RATIOS),
    { name: t('strategy.tab.trades'), heads: 1, rows: tradeRows(d, everyTrade(d)) },
    { name: t('strategy.tab.properties'), rows: propertyRows(d, (v) => (typeof v === 'number' ? v : String(v))) },
  ];
}
