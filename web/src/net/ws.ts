import { Emitter } from '../core/events';
import type {
  Adj,
  IndicatorSubMsg,
  QuoteItem,
  ServerWSMessage,
  Session,
  WSAlertFiredMsg,
  WSAlertLogMsg,
  WSBarMsg,
  WSDepthMsg,
  WSTopMsg,
  WSDocChangedMsg,
  WSIndicatorErrorMsg,
  WSIndicatorUpdateMsg,
  WSPaperMsg,
  WSStateChangedMsg,
} from './types';

export type ConnectionState = 'connecting' | 'connected' | 'reconnecting' | 'closed';

export interface SocketEvents {
  bar: WSBarMsg;
  indicator: WSIndicatorUpdateMsg;
  indicatorError: WSIndicatorErrorMsg;
  quotes: QuoteItem[];
  depth: WSDepthMsg;
  top: WSTopMsg;
  state: WSStateChangedMsg;
  doc: WSDocChangedMsg;
  alertFired: WSAlertFiredMsg;
  alertLog: WSAlertLogMsg;
  alertsChanged: void;
  paper: WSPaperMsg;
  /** The server closed the socket because the session ended. */
  revoked: void;
  status: ConnectionState;
  /** Connected again after a break: consumers refetch what they may have missed. */
  resumed: void;
}

interface ChartSub {
  symbol: string;
  tf: string;
  session?: Session;
  adj?: Adj;
  indicators: IndicatorSubMsg[];
}

// The server allows a burst of 30 and 10 messages a second; stay below both.
const BURST = 24;
const PER_SECOND = 8;
const MAX_BACKOFF = 30_000;
/** So long for a connection to come about: in a network that swallows everything the browser waits for minutes. */
const OPEN_MS = 15_000;

/** `none`: nobody answers; `late`: not yet, which a connection that is dead without saying so looks like as well */
export type SessionAnswer = 'in' | 'out' | 'none' | 'late';

/**
 * One WebSocket per tab for all charts (protocol v2). Reconnects with backoff and
 * then restores every subscription. Messages are paced, and a newer message of the
 * same kind for the same chart replaces one that is still waiting.
 *
 * A browser does not say why a connection broke or was refused, so after each time the server is asked whether the
 * session goes on, instead of trying the socket blindly: a page that was signed out learns it, and a server that
 * cannot be reached is asked no more often than before. That a connection is dead without saying so is noticed by
 * pulse.ts.
 */
export class MarketSocket {
  readonly events = new Emitter<SocketEvents>();
  private ws: WebSocket | null = null;
  private stopped = true;
  private backoffMs = 1000;
  private everConnected = false;
  /** Counts the attempts to connect: an older one that is still waiting ends. */
  private turn = 0;
  /** Ends the pause before the next attempt */
  private hurry: (() => void) | null = null;
  private openTimer: ReturnType<typeof setTimeout> | null = null;
  /** Counts the messages of the server. */
  heard = 0;

  private charts = new Map<string, ChartSub>();
  private quoteSyms: string[] = [];
  private depth = { symbol: '', step: 0 };
  private tops: string[] = [];

  private queue = new Map<string, unknown>();
  private tokens = BURST;
  private refilledAt = 0;
  private drainTimer: ReturnType<typeof setTimeout> | null = null;
  private current: ConnectionState = 'closed';

  constructor(
    private readonly url = (): string =>
      `${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}/ws`,
    private readonly ask = (): Promise<SessionAnswer> => Promise.resolve('late'),
  ) {}

  get status(): ConnectionState {
    return this.current;
  }

  connect(): void {
    if (!this.stopped) return this.wake();
    this.stopped = false;
    this.backoffMs = 1000;
    this.open();
  }

  disconnect(): void {
    this.stopped = true;
    this.turn++;
    this.clearTimers();
    this.queue.clear();
    this.letGo(1000, 'logout');
    this.setStatus('closed');
  }

  /** No waiting for the next attempt */
  wake(): void {
    this.backoffMs = 1000;
    this.hurry?.();
  }

  /** The connection is dead, or will be: the next one, at once or after asking the server. */
  renew(atOnce: boolean): void {
    if (this.stopped) return;
    if (atOnce) return this.open();
    this.letGo();
    this.clearTimers();
    void this.again();
  }

  /** Asks for a sign of life, which counts in `heard`. */
  ping(): void {
    this.send('ping', { type: 'ping' });
  }

  subChart(chart: string, symbol: string, tf: string, session?: Session, adj?: Adj): void {
    const prev = this.charts.get(chart);
    this.charts.set(chart, { symbol, tf, session, adj, indicators: prev?.indicators ?? [] });
    this.sendChart(chart);
  }

  unsubChart(chart: string): void {
    if (!this.charts.delete(chart)) return;
    this.queue.delete(`ind:${chart}`);
    this.send(`chart:${chart}`, { type: 'unsub_chart', chart });
  }

  subIndicators(chart: string, indicators: IndicatorSubMsg[]): void {
    const sub = this.charts.get(chart);
    if (!sub) return;
    const hadNone = sub.indicators.length === 0;
    sub.indicators = indicators;
    if (hadNone && indicators.length === 0) return;
    this.send(`ind:${chart}`, { type: 'sub_indicators', chart, indicators });
  }

  subQuotes(symbols: string[]): void {
    this.quoteSyms = Array.from(new Set(symbols));
    this.send('quotes', { type: 'sub_quotes', symbols: this.quoteSyms });
  }

  /** The order book of one symbol, in rows of `step`; '' for none. */
  subDepth(symbol: string, step: number): void {
    this.depth = { symbol, step };
    this.send('depth', { type: 'sub_depth', ...this.depth });
  }

  /** The best bid and ask of these symbols, and of no others. */
  subTops(symbols: string[]): void {
    this.tops = symbols;
    this.send('tops', { type: 'sub_tops', symbols });
  }

  private sendChart(chart: string): void {
    const sub = this.charts.get(chart);
    if (!sub) return;
    this.send(`chart:${chart}`, {
      type: 'sub_chart',
      chart,
      symbol: sub.symbol,
      tf: sub.tf,
      session: sub.session,
      adj: sub.adj,
    });
    if (sub.indicators.length > 0) {
      this.send(`ind:${chart}`, { type: 'sub_indicators', chart, indicators: sub.indicators });
    }
  }

  private open(): void {
    if (this.stopped) return;
    this.turn++;
    this.clearTimers();
    this.letGo();
    this.setStatus(this.everConnected ? 'reconnecting' : 'connecting');
    const ws = new WebSocket(this.url());
    this.ws = ws;
    this.openTimer = setTimeout(() => this.renew(false), OPEN_MS);

    ws.onopen = () => {
      this.clearTimers();
      this.backoffMs = 1000;
      this.tokens = BURST;
      this.refilledAt = performance.now();
      this.queue.clear();
      this.setStatus('connected');
      for (const chart of this.charts.keys()) this.sendChart(chart);
      if (this.quoteSyms.length > 0) this.subQuotes(this.quoteSyms);
      if (this.depth.symbol) this.subDepth(this.depth.symbol, this.depth.step);
      if (this.tops.length > 0) this.subTops(this.tops);
      if (this.everConnected) this.events.emit('resumed', undefined);
      this.everConnected = true;
    };
    ws.onmessage = (ev) => {
      this.heard++;
      this.receive(ev.data);
    };
    ws.onclose = (ev) => {
      this.ws = null;
      this.clearTimers();
      if (this.stopped) return;
      if (ev.code === 1008) this.ended();
      else void this.again();
    };
  }

  /** The server says that the session is over. */
  private ended(): void {
    this.stopped = true;
    this.setStatus('closed');
    this.events.emit('revoked', undefined);
  }

  /** The connection broke, or did not come about: asks, waits and opens the next one. */
  private async again(): Promise<void> {
    const turn = ++this.turn;
    this.setStatus('reconnecting');
    for (let waited = false; ; waited = true) {
      const answer = await this.ask();
      if (turn !== this.turn) return;
      if (answer === 'out') return this.ended();
      if (answer !== 'none' && waited) return this.open();
      const delay = this.backoffMs;
      this.backoffMs = Math.min(delay * 2, MAX_BACKOFF);
      await new Promise<void>((go) => {
        const timer = setTimeout(go, delay);
        this.hurry = () => {
          clearTimeout(timer);
          go();
        };
      });
      if (turn !== this.turn) return;
      this.hurry = null;
      if (answer !== 'none') return this.open();
    }
  }

  /** Has nothing to do with the present connection any more. */
  private letGo(code?: number, reason?: string): void {
    const { ws } = this;
    this.ws = null;
    if (!ws) return;
    ws.onclose = ws.onmessage = ws.onerror = ws.onopen = null;
    ws.close(code, reason);
  }

  private receive(data: unknown): void {
    if (typeof data !== 'string') return;
    let msg: ServerWSMessage;
    try {
      msg = JSON.parse(data) as ServerWSMessage;
    } catch {
      return;
    }
    switch (msg.type) {
      case 'bar':
        return this.events.emit('bar', msg);
      case 'indicator_update':
        return this.events.emit('indicator', msg);
      case 'indicator_error':
        return this.events.emit('indicatorError', msg);
      case 'quotes':
        return this.events.emit('quotes', msg.quotes ?? []);
      case 'depth':
        return this.events.emit('depth', msg);
      case 'top':
        return this.events.emit('top', msg);
      case 'state_changed':
        return this.events.emit('state', msg);
      case 'doc_changed':
        return this.events.emit('doc', msg);
      case 'alert_fired':
        return this.events.emit('alertFired', msg);
      case 'alert_log':
        return this.events.emit('alertLog', msg);
      case 'alerts_changed':
        return this.events.emit('alertsChanged', undefined);
      case 'paper':
        return this.events.emit('paper', msg);
      case 'error':
        console.warn('server:', msg.message, msg.chart ?? '');
        return;
    }
  }

  private send(key: string, payload: unknown): void {
    if (this.ws?.readyState !== WebSocket.OPEN) return;
    this.queue.set(key, payload);
    this.drain();
  }

  private drain(): void {
    const ws = this.ws;
    if (ws?.readyState !== WebSocket.OPEN) return;
    const now = performance.now(); // the clock of the machine may be set back
    this.tokens = Math.min(BURST, this.tokens + ((now - this.refilledAt) / 1000) * PER_SECOND);
    this.refilledAt = now;
    for (const [key, payload] of this.queue) {
      if (this.tokens < 1) break;
      this.tokens -= 1;
      this.queue.delete(key);
      ws.send(JSON.stringify(payload));
    }
    if (this.queue.size > 0 && this.drainTimer === null) {
      this.drainTimer = setTimeout(() => {
        this.drainTimer = null;
        this.drain();
      }, 1000 / PER_SECOND);
    }
  }

  private setStatus(s: ConnectionState): void {
    if (this.current === s) return;
    this.current = s;
    this.events.emit('status', s);
  }

  private clearTimers(): void {
    this.hurry?.();
    this.hurry = null;
    if (this.openTimer !== null) clearTimeout(this.openTimer);
    if (this.drainTimer !== null) clearTimeout(this.drainTimer);
    this.openTimer = this.drainTimer = null;
  }
}
