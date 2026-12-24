import type { ChartController } from '../../chart/controller';
import { t } from '../../core/i18n';
import type { AlertCondition, AlertOperand, Bar } from '../../net/types';
import './footprint-messages';

/** Things of the volume footprint of a bar, as server/internal/alerts/footprint.go names them. */
export const PRINT_NUMBERS = ['delta', 'bought', 'sold'] as const;
export const PRINT_EVENTS = ['buyImbalance', 'buyStack', 'sellImbalance', 'sellStack'] as const;
export const PRINT_PRICES = ['poc', 'vah', 'val'] as const;
export type PrintFigure = (typeof PRINT_NUMBERS)[number] | (typeof PRINT_EVENTS)[number] | (typeof PRINT_PRICES)[number];

export interface PrintInputs {
  figure: PrintFigure;
  /** Of a price: 0 the bar that runs, 1 the one before */
  back?: number;
  rowSize?: number;
  imbalance?: number;
  stack?: number;
  valueArea?: number;
}

export const PRINT_DEFAULTS = { imbalance: 300, stack: 3, valueArea: 70 };

const has = (list: readonly string[], o: AlertOperand | undefined): boolean => o?.type === 'footprint' && list.includes(String(o.inputs?.figure));
export const isPrint = (o: AlertOperand | undefined): boolean => o?.type === 'footprint';
export const isPrintEvent = (o: AlertOperand | undefined): boolean => has(PRINT_EVENTS, o);
export const isPrintPrice = (o: AlertOperand | undefined): boolean => has(PRINT_PRICES, o);
export const printInputs = (o: AlertOperand): PrintInputs => o.inputs as unknown as PrintInputs;

/** Only Binance, whose symbols have no prefix, says how much was bought. As `TellsBought` on the server. */
export const tellsBought = (symbol: string): boolean => /^[A-Z0-9]+(\.P)?$/.test(symbol);

export const printOperand = (figure: PrintFigure, more: Partial<PrintInputs> = {}): AlertOperand => ({ type: 'footprint', inputs: { ...PRINT_DEFAULTS, ...more, figure } });
export const withPrint = (o: AlertOperand, p: Partial<PrintInputs>): AlertOperand => ({ type: 'footprint', inputs: { ...o.inputs, ...p } });

/** The options of the footprint on a chart, so that the alert sees what is drawn there. */
export function printOptions(c: ChartController | null): Partial<PrintInputs> {
  if (c?.type !== 'footprint') return {};
  const o = c.typeOptions();
  return {
    imbalance: Number(o.imbalance) || PRINT_DEFAULTS.imbalance,
    stack: Number(o.stack) || PRINT_DEFAULTS.stack,
    valueArea: Number(o.valueArea) || PRINT_DEFAULTS.valueArea,
    ...(o.rowLayout === 'ticks' ? { rowSize: Number((Math.max(1, Number(o.ticks) || 1) * c.tick()).toPrecision(12)) } : {}),
  };
}

export function printText(o: AlertOperand): string {
  const i = printInputs(o);
  const name = t(`alert.print.${i.figure}`);
  return isPrintPrice(o) ? t('alert.print.text', { when: t(`alert.print.back.${i.back ?? 0}`), level: name }) : name;
}

/** Takes away what does not go with a footprint on the left, or a price of one on the right. */
export function settlePrint(c: AlertCondition): AlertCondition {
  const { tf: _own, ...out } = { ...c };
  if (isPrintPrice(out.left)) out.left = withPrint(out.left, { figure: 'delta', back: undefined });
  if (isPrint(out.left)) for (const side of ['right', 'right2'] as const) if (out[side] && out[side].type !== 'value') delete out[side];
  if (out.left.type !== 'price') for (const side of ['right', 'right2'] as const) if (isPrint(out[side])) delete out[side];
  return out;
}

/** A number to begin with: what bars usually have of it, to two digits. */
export function usual(figure: PrintFigure, bars: ReadonlyArray<Pick<Bar, 'volume' | 'buy'>>): number {
  const list = bars.slice(-21, -1).filter((b) => b.buy !== undefined);
  if (list.length === 0) return 0;
  const of = (b: Pick<Bar, 'volume' | 'buy'>): number => {
    const buy = b.buy ?? 0;
    return figure === 'bought' ? buy : figure === 'sold' ? b.volume - buy : Math.abs(2 * buy - b.volume);
  };
  return Number((list.reduce((sum, b) => sum + of(b), 0) / list.length).toPrecision(2));
}
