import type { MarketApi } from '../chart/loader';
import type { IndicatorApi } from '../indicators/manager';
import { askSession, broken, getBars, getSymbolInfo, outlives, runIndicator } from './api-first';
import { QuoteHub } from './quotes';
import { MarketSocket } from './ws';

/** The tab's one connection for live data; every chart and list shares it. */
export const socket = new MarketSocket(undefined, askSession);
socket.events.on('status', (s) => broken(s === 'reconnecting'));
/** Whether this state or document very probably arrives, whatever becomes of the page. */
export const arrives = (what: unknown): boolean => socket.status === 'connected' && outlives(what);
export const quotes = new QuoteHub((symbols) => socket.subQuotes(symbols));
socket.events.on('quotes', (items) => quotes.receive(items));

export const marketApi: MarketApi = {
  bars: getBars,
  info: getSymbolInfo,
  subscribe: (...sub) => socket.subChart(...sub),
  unsubscribe: (chart) => socket.unsubChart(chart),
  onBar: (fn) => socket.events.on('bar', fn),
  onResumed: (fn) => socket.events.on('resumed', () => fn()),
};

export const indicatorApi: IndicatorApi = {
  run: runIndicator,
  subscribe: (chart, list) => socket.subIndicators(chart, list),
  onUpdate: (fn) => socket.events.on('indicator', fn),
  onError: (fn) => socket.events.on('indicatorError', fn),
  onResumed: marketApi.onResumed,
};
