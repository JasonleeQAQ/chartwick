/** Wire types only: what the server sends and accepts. */

import type { PaperAccount, PaperEvent } from '../features/paper/types';
import type { StrategyProps } from '../features/strategy/types';
import type { WSIndicatorErrorMsg, WSIndicatorUpdateMsg } from './indicator-types';

export * from './indicator-types';

export type Theme = 'dark' | 'light';
export type Session = 'rth' | 'eth';

export interface AuthStatus {
  needsSetup: boolean;
  authenticated: boolean;
}

/** Columnar bars. `more`: older bars exist before the first one. */
/**
 * How older prices differ from the usual ones: adjusted for splits alone, with the dividends left in; or, of a
 * continuous contract, moved by the gaps between its months
 */
export type Adj = 'splits' | 'back';

export interface BarsResponse {
  symbol: string;
  tf: string;
  t: number[];
  o: number[];
  h: number[];
  l: number[];
  c: number[];
  v: number[];
  more: boolean;
  /** Newer bars exist after the last one (only for a request with `to`) */
  newer?: boolean;
  /** The session these bars are of */
  session?: Session;
  adj?: Adj;
}

export interface Bar {
  /** Unix seconds */
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface SearchResult {
  symbol: string;
  code: string;
  name: string;
  kind: string;
  /** Where it is traded; missing for an expression */
  exchange?: string;
}

/** What a search is limited to; the server does it, before it cuts the list. */
export interface SearchLimits {
  kind?: string;
  exchange?: string;
  source?: string;
}

/** `GET /api/search/places`; `kind` is of all its symbols, "" where they differ. */
export interface SearchPlaces {
  exchanges: Array<{ name: string; kind: string }>;
  sources: Array<{ name: string; kind: string }>;
}

/** `GET /api/symbol`. Everything but the symbol may be missing. */
export interface SymbolInfo {
  symbol: string;
  name?: string;
  exchange?: string;
  kind?: string;
  currency?: string;
  /** IANA zone of the exchange */
  timezone?: string;
  hours?: TradingHours;
  /** Null when the source does not say */
  tick?: number | null;
  decimals?: number | null;
  source?: string;
  /** Minutes the data is behind */
  delay?: number | 'realtime' | 'unknown';
  /** The running session has no bar yet at the source in use */
  missing?: 'today';
  hasVolume?: boolean;
  hasSeconds?: boolean;
  /** With the prefix of its exchange, for lists other programs read */
  ticker?: string;
  /** Of a US company, in English; with many symbols at once only */
  industry?: string;
  /** No exchange known to the server has it */
  unlisted?: boolean;
  /** Continuous contracts of the same future, the front month first */
  months?: string[];
  /** Sessions its intraday bars can be asked for */
  sessions?: Session[];
  /** Its bars come adjusted for dividends or not */
  dividends?: boolean;
  /** They come without the jumps between contract months or with them */
  rolls?: boolean;
  defaultSession?: Session;
}

/** Times of day in the exchange's zone; a close before its open is on the next day. */
export interface TradingHours {
  regular: Array<[string, string]>;
  extended: Array<[string, string]>;
  weekend: boolean;
  allDay: boolean;
}

export interface WatchSymbol {
  symbol: string;
  display?: string;
}

export interface WatchSection {
  /** '' for the symbols above the first heading */
  name: string;
  symbols: WatchSymbol[];
  collapsed?: boolean;
}

export interface Watchlist {
  id: string;
  name: string;
  sections: WatchSection[];
}

/** `GET|PUT /api/state`, version 2. Layouts live in the document store. */
export interface AppState {
  version: number;
  activeWatchlist: string;
  watchlists: Watchlist[];
  prefs: Record<string, unknown>;
  activeLayout: string;
  /** Set by the server, see docs/API.md */
  revision?: number;
}

export type DocKind =
  | 'layout'
  | 'drawings'
  | 'drawing_template'
  | 'indicator_template'
  | 'chart_template'
  | 'note'
  | 'screener'
  | 'newsflow'
  | 'alert_preset'
  | 'misc'
  | 'portfolio';

export interface Doc<T> {
  id: string;
  rev: number;
  updatedAt: number;
  data: T;
}

// --- Alerts ---

export type AlertOp =
  | 'crossing'
  | 'crossing_up'
  | 'crossing_down'
  | 'greater'
  | 'less'
  | 'entering'
  | 'exiting'
  | 'inside'
  | 'outside'
  | 'moving_up'
  | 'moving_down'
  | 'moving_up_pct'
  | 'moving_down_pct'
  | 'fires'
  | 'reaches'
  | 'happens';
export type AlertTrigger = 'once' | 'once_per_bar' | 'once_per_bar_close' | 'once_per_minute' | 'every';
export type AlertStatus = 'active' | 'paused' | 'triggered' | 'expired' | 'error';
export type AlertType = 'price' | 'indicator' | 'drawing' | 'script' | 'strategy' | 'watchlist' | 'time' | 'event' | 'company';

/** The geometry of a drawing; with docId and id the server follows its edits. */
export interface AlertDrawing {
  docId?: string;
  id?: string;
  tool?: string;
  shape?: 'level' | 'line' | 'channel' | 'box' | 'levels' | 'time' | 'plan';
  points: Array<{ t: number; p: number }>;
  extendLeft?: boolean;
  extendRight?: boolean;
  edge?: 'upper' | 'lower' | 'middle';
  /** Ratio of a Fibonacci level */
  level?: number;
  reverse?: boolean;
  /** It was deleted; the alert goes on with the last geometry */
  gone?: boolean;
}

/** Something that is told, not a price: docs/API.md, "Alerts on events" */
export interface AlertEvent {
  kind: 'story' | 'earnings' | 'results' | 'filing';
  /** Of a story: lists with commas, one of these must be in its title, none of those may be */
  words?: string;
  not?: string;
  lang?: 'en' | 'zh';
  /** Id of a saved news flow, instead of a symbol */
  flow?: string;
  /** Before a report */
  days?: number;
  /** Of a filing; none for all */
  forms?: string[];
}

export interface AlertOperand {
  /** 'level': of a profile; which one is in `inputs`, see panels/alerts/level-text */
  type: 'value' | 'price' | 'plot' | 'drawing' | 'condition' | 'alert' | 'order' | 'time' | 'event' | 'figure' | 'report' | 'forecast' | 'level';
  value?: number;
  /** Of a time on the right: Unix seconds */
  at?: number;
  field?: 'open' | 'high' | 'low' | 'close';
  indicatorId?: string;
  inputs?: Record<string, unknown>;
  /** Properties changed of a strategy */
  strategy?: StrategyProps;
  /** Index of the plot, or of the alertcondition() */
  plot?: number;
  plotTitle?: string;
  drawing?: AlertDrawing;
  event?: AlertEvent;
  /** Of a company: a column of the screener ('pe', 'roe.t'), or of a report 'eps' or 'revenue' */
  figure?: string;
}

/** Where the levels of a profile are now; null for one it does not have. */
export interface AlertLevels {
  poc: number | null;
  vah: number | null;
  val: number | null;
  poorHigh: number | null;
  poorLow: number | null;
  singles: Array<[number, number]>;
  from?: number;
  to?: number;
}

export interface AlertCondition {
  left: AlertOperand;
  op: AlertOp;
  right?: AlertOperand;
  right2?: AlertOperand;
  /** How many bars back a `moving_…` looks */
  bars?: number;
  /** Interval of its indicators where it is longer than the alert's */
  tf?: string;
}

export interface AlertNotify {
  popup: boolean;
  /** Also to devices without an open page */
  push?: boolean;
  sound?: { id: string; seconds?: number };
  webhook?: { url: string };
  /** Makes noise at quiet times too */
  loud?: boolean;
}

/** A time of the day at which alerts may make noise, by the clocks of `zone` */
export interface AlertSpan {
  /** On which it begins, 0 for Sunday */
  days: number[];
  from: string;
  /** On the next day when it is not after `from` */
  to: string;
  zone: string;
}

export interface AlertQuiet {
  on: boolean;
  loud: AlertSpan[];
  /** What devices get at other times */
  push: 'silent' | 'none';
  holdWebhooks?: boolean;
}

/** The times, and what the server makes of them now. Unix seconds. */
export interface AlertQuietNow extends AlertQuiet {
  loudUntil?: number;
  now: number;
  quiet: boolean;
  /** When that changes; missing for never */
  until?: number;
}

export interface AlertUpsertInput {
  name?: string;
  symbol?: string;
  /** Id of a list: judged for each of its symbols */
  watchlist?: string;
  tf?: string;
  session?: string;
  adj?: Adj | '';
  conditions: AlertCondition[];
  trigger: AlertTrigger;
  cooldownSec?: number;
  /** Unix seconds, 0 for never */
  expiresAt?: number;
  message?: string;
  notify?: AlertNotify;
  enabled?: boolean;
}

export interface AlertItem {
  id: string;
  name: string;
  symbol: string;
  watchlist?: string;
  tf?: string;
  session?: string;
  adj?: Adj | '';
  conditions: AlertCondition[];
  trigger: AlertTrigger;
  cooldownSec?: number;
  expiresAt?: number;
  message: string;
  notify: AlertNotify;
  enabled: boolean;
  createdAt: number;
  updatedAt: number;
  armedAt: number;
  lastTriggeredAt?: number;
  triggerCount?: number;
  status: AlertStatus;
  type: AlertType;
  error?: { code: string; message: string; zh?: string };
  /** Nothing is wrong, but it cannot tell yet: of an alert on a company */
  hint?: { code: string; message: string; zh?: string };
  /** Of a watchlist: the error code of each symbol in trouble */
  symbolErrors?: Record<string, string>;
}

export interface AlertDelivery {
  status: 'ok' | 'failed' | 'pending';
  code?: number;
  error?: string;
  tries?: number;
  ms?: number;
}

export interface AlertLogEntry {
  id: string;
  alertId: string;
  name?: string;
  type: AlertType;
  symbol: string;
  tf?: string;
  message: string;
  price: number;
  value?: number;
  level: number;
  barTime?: number;
  firedAt: number;
  /** The time it waited for: long before `firedAt` if the server was off then */
  dueAt?: number;
  /** Which prices of a position were crossed */
  parts?: Array<'entry' | 'target' | 'stop'>;
  /** Where to read of an event */
  url?: string;
  notify: { popup: boolean; push?: boolean; sound?: { id: string; seconds?: number } };
  /** It fired at a quiet time: `notify` is what was left of what the alert asks for */
  quiet?: boolean;
  webhook?: AlertDelivery;
  /** Set where it did not fire: its script fails, as `message` says */
  problem?: { code: string; message: string; zh?: string };
}

export type AlertBulkAction = 'pause' | 'resume' | 'restart' | 'delete' | 'push' | 'no_push' | 'loud' | 'no_loud';

export interface AlertLogQuery {
  limit?: number;
  offset?: number;
  alertId?: string;
  symbol?: string;
  tf?: string;
  type?: string;
  q?: string;
  webhook?: string;
}

export interface QuoteItem {
  symbol: string;
  last: number;
  open: number;
  chg: number;
  /** Volume of a stock's session, of a coin's last 24 hours, where the source tells it with the price */
  vol?: number;
  /** Price of a US stock before or after the regular hours; `last` stays that of the regular ones. See `extOf`. */
  ext?: ExtQuote;
}

export interface ExtQuote {
  session: 'pre' | 'post';
  price: number;
  /** From the regular close, as a fraction */
  chg: number;
  /** When it was traded, and when those hours end: Unix seconds */
  at: number;
  until: number;
}


/** A bar for every chart of this tab that shows symbol + tf + session. */
export interface WSBarMsg {
  type: 'bar';
  symbol: string;
  tf: string;
  session?: Session;
  adj?: Adj;
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
  closed: boolean;
}

export interface WSQuotesMsg {
  type: 'quotes';
  quotes: QuoteItem[];
}

export interface WSStateChangedMsg {
  type: 'state_changed';
  state: AppState;
  clientId?: string;
}

export interface WSDocChangedMsg {
  type: 'doc_changed';
  kind: DocKind;
  id: string;
  rev: number;
  deleted?: boolean;
  clientId?: string;
}

export interface WSAlertFiredMsg {
  type: 'alert_fired';
  event: AlertLogEntry;
  alert: AlertItem;
}

/** An entry of the log has changed: its webhook was sent, or failed. */
export interface WSAlertLogMsg {
  type: 'alert_log';
  event: AlertLogEntry;
}

export interface WSAlertsChangedMsg {
  type: 'alerts_changed';
}

export interface WSPongMsg {
  type: 'pong';
}

/** Why there is no order book: no public one, not here yet, the exchange refuses, too many are followed. */
export type DepthState = 'none' | 'wait' | 'refused' | 'full';

/** An order book, put together in steps of price; docs/API.md. */
export interface WSDepthMsg {
  type: 'depth';
  symbol: string;
  exchange?: string;
  state?: DepthState;
  step?: number;
  bid?: number;
  ask?: number;
  /** Price and size, the best first */
  bids?: Array<[number, number]>;
  asks?: Array<[number, number]>;
  /** First and last price of which all orders are known */
  low?: number;
  high?: number;
}

/** The best bid and ask of a symbol; with a `state` there are none. */
export interface WSTopMsg {
  type: 'top';
  symbol: string;
  state?: DepthState;
  bid?: number;
  ask?: number;
}

export interface WSErrorMsg {
  type: 'error';
  message: string;
  chart?: string;
}

/** A paper trading account changed; without `account` it was deleted. */
export interface WSPaperMsg {
  type: 'paper';
  id: string;
  account?: PaperAccount;
  events?: PaperEvent[];
}

export type ServerWSMessage =
  | WSPaperMsg
  | WSBarMsg
  | WSDepthMsg
  | WSTopMsg
  | WSQuotesMsg
  | WSIndicatorUpdateMsg
  | WSIndicatorErrorMsg
  | WSStateChangedMsg
  | WSDocChangedMsg
  | WSAlertFiredMsg
  | WSAlertLogMsg
  | WSAlertsChangedMsg
  | WSPongMsg
  | WSErrorMsg;
