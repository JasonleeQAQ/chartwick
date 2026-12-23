import type { ChartController } from '../../chart/controller';
import { charts } from '../../chart/host';
import { Emitter } from '../../core/events';
import { prefs } from '../../core/store';
import { workspace } from '../../layout/workspace';
import { socket } from '../../net/market';
import type { DepthState } from '../../net/types';
import { lastPrice } from '../paper/actions';
import { replay } from '../replay/service';
import { bookOf, stepsOf, tradable, usualStep, type Book } from './model';

/** Why there is no book: what the server says, or that the chart is in a replay. */
export type Missing = DepthState | 'replay';

/** The order book of the active chart's symbol, followed only while the ladder is open. */
class DepthService {
  readonly events = new Emitter<{ book: void; look: void; centre: void }>();
  chart: ChartController | null = null;
  symbol = '';
  exchange = '';
  book: Book | null = null;
  missing: Missing | null = 'wait';
  open = false;
  private asked = '';
  /** Of the chart that is followed: its price, its kind and the end of its replay come later than itself. */
  private offChart: Array<() => void> = [];

  start(): () => void {
    this.open = true;
    const follow = (): void => this.follow();
    const off = [
      workspace.events.on('active', follow),
      replay.events.on('changed', follow),
      prefs.on('depth.steps', follow),
      prefs.on('depth.auto', () => this.events.emit('look', undefined)),
      socket.events.on('status', (s) => {
        // What was there before the break is not what is there now.
        if (s !== 'connected' && !this.missing) this.set('wait');
      }),
      socket.events.on('depth', (m) => {
        if (m.symbol !== this.symbol || (m.step && m.step !== this.step) || this.chart?.replay) return;
        this.exchange = m.exchange ?? '';
        const book = bookOf(m);
        this.set(m.state ?? (book ? null : 'wait'), book);
      }),
    ];
    this.follow();
    return () => {
      this.open = false;
      off.forEach((f) => f());
      this.offChart.forEach((f) => f());
      this.chart = null;
      this.symbol = this.asked = '';
      this.book = null;
      socket.subDepth('', 0);
    };
  }

  private set(missing: Missing | null, book: Book | null = null): void {
    this.missing = missing;
    this.book = book;
    this.events.emit('book', undefined);
  }

  private follow(): void {
    const c = charts.active();
    const last = c ? lastPrice(c) : undefined;
    if (c !== this.chart) {
      this.offChart.forEach((f) => f());
      this.offChart = c ? [c.events.on('info', () => this.follow()), c.events.on('bars', (x) => void (x.reason !== 'live' && this.follow()))] : [];
    }
    this.chart = c;
    const symbol = c?.symbol ?? '';
    const other = symbol !== this.symbol;
    this.symbol = symbol;
    if (c?.replay) {
      this.ask('', 0);
      this.set('replay');
    } else if (!symbol || (last === undefined && this.kind === 'crypto')) {
      // The rows need a price to be as high as is useful.
      this.ask('', 0);
      this.set('wait');
    } else if (this.ask(symbol, this.step) && (other || !this.book)) this.set('wait'); // the old rows stay until those of another height are there
    if (other) this.events.emit('centre', undefined);
    this.events.emit('look', undefined);
  }

  /** Whether that is another question than before. */
  private ask(symbol: string, step: number): boolean {
    const key = symbol && `${symbol} ${step}`;
    if (key === this.asked) return false;
    this.asked = key;
    socket.subDepth(symbol, step);
    return true;
  }

  get trading(): ChartController | null {
    return tradable(this.chart, this.symbol);
  }

  get kind(): string {
    return this.chart?.info?.kind ?? '';
  }
  get tick(): number {
    return this.chart?.info?.tick || this.chart?.tick() || 0.01;
  }
  get steps(): number[] {
    return stepsOf(this.tick, this.last ?? this.tick);
  }
  get last(): number | undefined {
    return this.chart ? lastPrice(this.chart) : undefined;
  }

  /** Chosen for this symbol; else kept as it was first found, so that rows do not change their height by themselves. */
  get step(): number {
    const own = prefs.get<Record<string, number>>('depth.steps', {})[this.symbol];
    if (own > 0) return own;
    if (this.usual?.symbol !== this.symbol || this.usual.tick !== this.tick) this.usual = { symbol: this.symbol, tick: this.tick, step: usualStep(this.tick, this.last ?? this.tick) };
    return this.usual.step;
  }
  private usual: { symbol: string; tick: number; step: number } | null = null;
  setStep(step: number): void {
    prefs.set('depth.steps', { ...prefs.get<Record<string, number>>('depth.steps', {}), [this.symbol]: step });
  }

  /** Whether the rows follow the price. */
  get auto(): boolean {
    return prefs.get<boolean>('depth.auto', true);
  }
  setAuto(on: boolean): void {
    prefs.set('depth.auto', on);
  }
  centre(): void {
    this.events.emit('centre', undefined);
  }
}

export const depth = new DepthService();
