import { t } from '../../core/i18n';
import { openMenu, type MenuItem } from '../../ui/menu';
import { withCondition, type NumberId } from './model';
import { screen } from './state';
import { CANDLE_SIDES, CANDLES, type CandleSide } from './technical';

const SIDES = Object.keys(CANDLE_SIDES) as CandleSide[];

/** Candlestick patterns are chosen by name, not between two numbers. */
export function openCandles(anchor: HTMLElement, col: NumberId): void {
  const now = screen.get().where.find((w) => w.col === col) ?? { col };
  const entry = (label: string, from?: number, to?: number): MenuItem => ({
    label,
    checked: now.from === from && now.to === to,
    run: () => screen.set(withCondition(screen.get(), { col, from, to })),
  });
  openMenu(
    anchor,
    [
      entry('mkt.candles.any'),
      'separator',
      ...SIDES.map((s) => entry(`mkt.candles.${s}`, ...CANDLE_SIDES[s])),
      'separator',
      ...SIDES.map((s): MenuItem => ({
        label: `mkt.candles.${s}.one`,
        submenu: CANDLES.filter(([code]) => code >= CANDLE_SIDES[s][0] && code <= CANDLE_SIDES[s][1]).map(([code, id]) => entry(`mkt.candle.${id}`, code, code)),
      })),
    ],
    { sheet: true, title: t(`mkt.col.${col}`) },
  );
}
