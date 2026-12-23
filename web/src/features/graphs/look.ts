import { figureText } from '../../panels/details/statement-rows';
import type { FigureKind } from '../../indicators/figures';
import { formatPrice, formatVolume, shortSymbol } from '../../core/format';
import { t } from '../../core/i18n';
import '../../indicators/figure-messages';
import { compact } from '../strategy/format';
import type { Line } from './model';
import { PRICE, type Entry, type GraphView } from './state';

/** Strokes of the figures when the colour is that of the company */
export const DASHES: ReadonlyArray<readonly number[]> = [[], [8, 4], [2, 3], [12, 4, 2, 4], [5, 2], [16, 5], [8, 3, 2, 3, 2, 3], [1, 5], [12, 3, 5, 3]];
export const colorOf = (slot: number): string => `--gr-${slot + 1}`;
export const nameOf = (figure: string): string => t(figure === PRICE ? 'gr.stock' : `fin.${figure}`);
export const titleOf = (l: Pick<Line, 'symbol' | 'figure'>): string => `${shortSymbol(l.symbol)} ${nameOf(l.figure)}`;

/** One company's figures have a colour each. With more of them the colour is the company and the stroke the figure. */
export const byFigure = (v: Pick<GraphView, 'symbols' | 'figures' | 'apart'>): boolean => v.symbols.length === 1 && !v.apart;

const slotOf = (list: readonly Entry[], id: string): number => list.find((e) => e.id === id)?.slot ?? 0;
export function lookOf(v: GraphView, l: Pick<Line, 'symbol' | 'figure'>): { color: string; dash: readonly number[] } {
  const price = l.figure === PRICE;
  if (byFigure(v)) return { color: price ? '--text-muted' : colorOf(slotOf(v.figures, l.figure)), dash: [] };
  return { color: colorOf(slotOf(v.symbols, l.symbol)), dash: v.apart ? [] : price ? [1, 3] : DASHES[slotOf(v.figures, l.figure)] };
}

/** The value itself, with its currency where it has one */
export function valueText(l: Pick<Line, 'kind' | 'currency' | 'figure'>, v: number): string {
  const text = l.figure === PRICE ? formatPrice(v, 2) : figureText(l.kind, v);
  return l.kind === 'money' || l.kind === 'share' ? `${text} ${l.currency}` : text;
}
const signed = (v: number): string => `${v > 0 ? '+' : v < 0 ? '−' : ''}${formatPrice(Math.abs(v), 1)}`;
export const growthText = (v: number | null): string => (v === null ? '—' : `${signed(v)}%`);
/** A change of it: in points for what is a percentage */
export const changeText = (kind: FigureKind, v: number | null): string => (v !== null && kind === 'percent' ? t('gr.points', { n: signed(v) }) : growthText(v));

/** Text of an axis */
export function axisText(kind: FigureKind, v: number): string {
  if (kind === 'percent') return `${compact(v)}%`;
  return kind === 'money' || kind === 'count' ? formatVolume(v).replace(/\.0+(?=[A-Z]|$)/, '').replace(/(\.\d)0(?=[A-Z])/, '$1') : compact(v);
}
