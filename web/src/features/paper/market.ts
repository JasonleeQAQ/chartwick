import type { ChartController } from '../../chart/controller';
import { converted } from '../../chart/convert/model';
import type { Unsub } from '../../core/events';
import { marketApi, quotes } from '../../net/market';
import type { SymbolInfo } from '../../net/types';
import { decimalsOf, priceText } from './format';
import { roundTo } from './math';
import { paper } from './service';
import type { PaperAccount } from './types';

/**
 * What a chart trades. One that only shows another currency or unit (chart/convert) trades the market
 * itself, in the money that market has: an order for a share seen in yen is an order for the share.
 * The chart shows such orders at the rates of now; `rate` is what a price of the market is multiplied
 * by, null while a pair has no price. In a replay the bars of the chart fill its orders, so there it
 * trades what it shows.
 */
export interface Market {
  symbol: string;
  rate: number | null;
  /** What the chart shows instead of the market's own prices; empty where it shows those */
  text: string;
}

const last = (symbol: string): number | undefined => quotes.live(symbol)?.last;

export function marketOf(c: ChartController): Market {
  const other = c.replay ? null : converted(c.symbol);
  return other ? { symbol: other.market, rate: other.rate(last), text: other.text } : { symbol: c.symbol, rate: 1, text: '' };
}

/** Orders and positions of these are on a chart; those of the expression itself are from before, or were made in a replay. */
export const symbolsOn = (c: ChartController): string[] => [...new Set([marketOf(c).symbol, c.symbol])];

/** What a price of a market is multiplied by on the chart; one of a market that is not on it stays in its own money. */
export function rateOf(c: ChartController, symbol: string): number | null {
  const m = marketOf(c);
  return symbol === m.symbol && symbol !== c.symbol ? m.rate : 1;
}

/** False while the rate of a converted chart is not known: its prices are then none of the market. */
export const priced = (c: ChartController): boolean => Boolean(marketOf(c).rate);

/** A price on the chart in the market's own money, on a tick of it; that of another market is in its own already. */
export function toMarket(c: ChartController, symbol: string, price: number): number | null {
  if (symbol === c.symbol) return c.roundToTick(price);
  const rate = rateOf(c, symbol);
  if (!rate) return null;
  const own = price / rate;
  const tick = paper.forChart(c)?.facts[symbol]?.tick ?? infos.get(symbol)?.tick ?? (own >= 1 ? 0.01 : 0.0001);
  return Number(roundTo(own, tick).toFixed(decimalsOf(tick)));
}

/** Of markets shown converted: the chart's own `info` is that of the expression. */
const infos = new Map<string, SymbolInfo>();
export const kindOf = (symbol: string): string => infos.get(symbol)?.kind ?? '';

/** `200.00 USD`: a price of a market whose chart shows another currency */
export const ownText = (a: PaperAccount | null, symbol: string, price: number): string =>
  [priceText(a?.facts[symbol], price), a?.facts[symbol]?.currency ?? infos.get(symbol)?.currency].filter(Boolean).join(' ');

/** Follows the prices that the rate of a chart comes from; `fn` runs when one changes. */
export function followRate(c: ChartController, fn: () => void): Unsub {
  let off: Unsub | null = null;
  const watch = (): void => {
    off?.();
    const other = converted(c.symbol);
    off = other ? quotes.subscribe([other.market, ...other.pairs], fn) : null;
    if (!other || infos.has(other.market)) return;
    marketApi.info(other.market).then(
      (i) => {
        infos.set(other.market, i);
        fn();
      },
      () => undefined, // Without it a price has the usual decimals.
    );
  };
  const stop = c.events.on('symbol', watch);
  watch();
  return () => {
    stop();
    off?.();
  };
}
