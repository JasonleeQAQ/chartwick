import type { IPriceLine, ISeriesPrimitive, Time } from 'lightweight-charts';
import { t } from '../../core/i18n';
import type { Unsub } from '../../core/events';
import { perFrame } from '../../core/scheduler';
import { quotes } from '../../net/market';
import { tops } from '../../net/top-prices';
import { extOf } from '../../net/quotes';
import type { Top } from '../../net/tops';
import type { ChartController } from '../controller';
import type { DisplayBar } from '../data';
import type { MarketApi } from '../loader';
import { MAIN } from '../panes';
import type { ChartPlugin } from '../plugins';
import { barEnd, countdownText } from '../market-time';
import { clockOf, previousClose, type SessionClock } from '../sessions';
import { lineStyle } from '../theme';
import { readingOf } from '../axes/strip';
import type { AnySeries } from '../types/registry';
import { isUp } from '../types/shared';
import { contrastText } from '../../ui/contrast';

interface Mark {
  id: string;
  title: string;
  price: number;
  line: boolean;
  label: boolean;
  color: string;
}

/** Highest, lowest and mean close of the bars from one index to another. */
export function visibleStats(bars: readonly DisplayBar[], from: number, to: number): { high: number; low: number; average: number } | null {
  let [high, low, sum, n] = [-Infinity, Infinity, 0, 0];
  for (let i = Math.max(0, from); i <= to && i < bars.length; i++) {
    const b = bars[i];
    if (b.high > high) high = b.high;
    if (b.low < low) low = b.low;
    sum += b.close;
    n++;
  }
  return n > 0 ? { high, low, average: sum / n } : null;
}

const PRE = '#fb8c00';
const POST = '#2962ff';
const BID = '#2962ff';
const ASK = '#ef5350';

/** y of the newest price, when it is on the scale: beyond it the chart would push a label to its edge, beside prices it has nothing to do with. */
const newestY = (c: ChartController): number | null => {
  const y = c.data.last ? c.panes.priceToY(MAIN, c.data.last.close) : null;
  return y !== null && y >= 0 && y <= (c.panes.rects()[0]?.height ?? Infinity) ? y : null;
};
/** A price as the scale writes it: in percent, or from 100, that is not the price. */
function writtenAs(c: ChartController, price: number): string {
  const mode = c.scales.get(MAIN).mode ?? 'normal';
  if (mode !== 'percent' && mode !== 'indexed') return c.formatPrice(price);
  const y = c.panes.priceToY(MAIN, price);
  const reading = readingOf(c, MAIN, c.mainSeries(), c.panes.rects()[0]?.height ?? 0);
  const v = y === null ? null : reading?.at(y);
  return typeof v === 'number' && reading ? reading.text(v) : '';
}
/** What the labels ask at every move of the crosshair. The options of a series are copied whenever one looks at them: they are looked at when they change. */
interface Own {
  /** These labels stand in for the one of the library, from the moment that one is switched off: never both. */
  on: boolean;
  /** The one colour of a line; candles have that of each bar. */
  line: string;
}

/** The colour the chart gives the label of the last price at this bar */
const colourAt = (c: ChartController, own: Own, i: number): string => {
  if (own.line || !c.data.bars[i]) return own.line;
  const { up, down } = c.settings.get().symbol;
  return isUp(c, i) ? up : down;
};

/** A label filled with the colour of the newest bar, in letters that can be read on it: candles may be white. */
export function filledLabel(c: ChartController, own: Own): { textColor: () => string; backColor: () => string } {
  const backColor = (): string => colourAt(c, own, c.data.length - 1);
  return { backColor, textColor: () => contrastText(backColor()) };
}

/**
 * Scrolled back, the chart library writes the close of the last bar on screen as if it were the price of now, away from the
 * line of the last price. Here the filled label stays at that line, and the bar on screen gets one without a filling.
 */
function lastPriceLabels(c: ChartController, own: Own): ISeriesPrimitive<Time> {
  const seen = (): number => Math.min(c.visibleBars().to, c.data.length - 1);
  // The library asks for all of it also while a label is not shown.
  const ask = <T>(fn: () => T, none: T) => (): T => (own.on && c.data.length > 0 ? fn() : none);
  const filled = filledLabel(c, own);
  const views = [
    {
      coordinate: ask(() => c.panes.priceToY(MAIN, c.data.bars[seen()]?.close ?? 0) ?? -100, -100),
      text: ask(() => writtenAs(c, c.data.bars[seen()]?.close ?? 0), ''),
      textColor: ask(() => colourAt(c, own, seen()), ''),
      backColor: ask(() => c.settings.get().canvas.color || c.palette().bg, ''),
      visible: ask(() => c.data.bars[seen()] !== undefined, false),
      tickVisible: () => false,
    },
    {
      coordinate: ask(() => newestY(c) ?? -100, -100),
      text: ask(() => writtenAs(c, c.data.last?.close ?? 0), ''),
      textColor: ask(filled.textColor, ''),
      backColor: ask(filled.backColor, ''),
      visible: ask(() => !c.data.hasNewer && newestY(c) !== null, false),
      tickVisible: () => false,
    },
  ];
  return { priceAxisViews: () => views };
}
/** Is the newest bar out of sight, or not even loaded? */
const scrolledBack = (c: ChartController): boolean => c.data.hasNewer || c.visibleBars().to < c.data.length - 1;

/** Lines and labels besides the last price: previous close, high, low and average on screen, price outside regular hours, best bid and ask, time left. */
export class PriceLabelsPlugin implements ChartPlugin {
  readonly id = 'price-labels';

  constructor(private readonly api: MarketApi) {}

  attach(c: ChartController): () => void {
    let clock = clockOf(c.info);
    let series: AnySeries | null = null;
    const lines = new Map<string, IPriceLine>();
    const extended = this.extendedPrice(c, () => clock, () => draw());

    const book = this.bestPrices(c, () => draw());

    const marks = (): Mark[] => {
      const s = c.settings.get().scales;
      const out: Mark[] = [];
      const { muted } = c.palette();
      const add = (id: string, title: string, price: number | null | undefined, line: boolean, label: boolean, color = muted): void => {
        if (typeof price === 'number' && Number.isFinite(price) && (line || label)) out.push({ id, title: t(title), price, line, label, color });
      };
      if (s.prevCloseLabel || s.prevCloseLine) add('prev', 'label.prevClose', previousClose(c.data.sourceBars(), c.tf, clock), s.prevCloseLine, s.prevCloseLabel);
      if (s.highLowLabel || s.highLowLine || s.averageLabel || s.averageLine) {
        const { from, to } = c.visibleBars();
        const st = visibleStats(c.data.bars, from, to);
        add('high', 'label.high', st?.high, s.highLowLine, s.highLowLabel);
        add('low', 'label.low', st?.low, s.highLowLine, s.highLowLabel);
        add('average', 'label.average', st?.average, s.averageLine, s.averageLabel);
      }
      // The newest averaged bar closes at a price nobody paid.
      if (c.typeOptions().real === true) add('real', 'label.real', c.data.allSourceBars().at(-1)?.close, true, true, c.palette().text);
      const ext = extended.now();
      if (ext) add('ext', `label.${ext.phase}`, ext.price, s.extLine, s.extLabel, ext.phase === 'pre' ? PRE : POST);
      const top = book.now();
      add('bid', 'label.bid', top?.bid, s.bidAskLine, s.bidAskLabel, BID);
      add('ask', 'label.ask', top?.ask, s.bidAskLine, s.bidAskLabel, ASK);
      return out;
    };

    const own: Own = { on: false, line: '' };
    let known = '';
    const ownLast = (): void => {
      const { lastPrice, priceLine } = c.settings.get().scales;
      const past = scrolledBack(c);
      const now = `${past} ${c.data.hasNewer}`;
      if (now === known) return;
      known = now;
      const series = c.mainSeries();
      // Years back only a part of the bars is loaded, and its last one is not the last price.
      const want = { lastValueVisible: lastPrice && !past, priceLineVisible: priceLine && !c.data.hasNewer };
      const has = series.options() as { lastValueVisible: boolean; priceLineVisible: boolean; color?: string; lineColor?: string };
      own.on = lastPrice && past;
      own.line = has.lineColor || (series.seriesType() === 'Line' && has.color) || '';
      if (has.lastValueVisible !== want.lastValueVisible || has.priceLineVisible !== want.priceLineVisible) series.applyOptions(want);
    };

    const draw = perFrame(() => {
      ownLast();
      const now = c.mainSeries();
      // The lines of an earlier main series went with it.
      if (series !== now) lines.clear();
      series = now;
      const want = marks();
      for (const [id, l] of lines) {
        if (want.some((m) => m.id === id)) continue;
        now.removePriceLine(l);
        lines.delete(id);
      }
      for (const m of want) {
        const opts = {
          price: m.price,
          color: m.color,
          lineWidth: 1 as const,
          lineStyle: lineStyle('dotted'),
          lineVisible: m.line,
          axisLabelVisible: m.label,
          title: m.label ? m.title : '',
        };
        const known = lines.get(m.id);
        if (known) known.applyOptions(opts);
        else lines.set(m.id, now.createPriceLine(opts));
      }
    });

    const countdown = this.countdown(c, own, () => clock);
    const offLast = c.panes.attachPrimitive(MAIN, lastPriceLabels(c, own));
    const settle = (): void => {
      draw();
      countdown.sync();
      extended.sync();
      book.sync();
    };
    const off = [
      // Not a frame later than the bars
      c.events.on('range', ownLast),
      ...(['bars', 'range', 'type', 'theme'] as const).map((k) => c.events.on(k, draw)),
      c.events.on('info', (info) => {
        clock = clockOf(info);
        settle();
      }),
      // The series was given its options anew, or is another.
      ...(['settings', 'symbol', 'type', 'theme', 'info', 'status'] as const).map((k) => c.events.on(k, () => ((known = ''), ownLast()))),
      ...(['settings', 'symbol', 'tf', 'status'] as const).map((k) => c.events.on(k, settle)),
    ];
    settle();
    return () => {
      draw.cancel();
      offLast();
      off.forEach((f) => f());
      countdown.stop();
      extended.stop();
      book.stop();
    };
  }

  /** Time left of the newest bar, in a label under the one of the last price. */
  private countdown(c: ChartController, own: Own, clock: () => SessionClock): { sync(): void; stop(): void } {
    let update: (() => void) | null = null;
    let text: string | null = null;
    /** Aligned, it is the first one below the last price and is moved right under it; else it has to stand there by itself. */
    const below = (): number => (c.settings.get().scales.alignLabels ? 0.5 : c.settings.get().canvas.fontSize + 7);
    // One list for good: the chart keeps in it where it moved the label so that none covers another.
    const axis = [
      {
        coordinate: () => (newestY(c) ?? -100) + below(),
        text: () => text ?? '',
        ...filledLabel(c, own),
        visible: () => text !== null && newestY(c) !== null,
        tickVisible: () => false,
      },
    ];
    const label: ISeriesPrimitive<Time> = {
      attached: (p) => (update = p.requestUpdate),
      detached: () => (update = null),
      priceAxisViews: () => axis,
    };
    const tick = (): void => {
      const b = c.data.last;
      const next = b && !c.data.hasNewer && !c.replay ? countdownText(barEnd(clock(), b.srcTo, c.tf, c.session ?? c.info?.defaultSession), Date.now() / 1000) : null;
      if (next === text) return;
      text = next;
      update?.();
    };
    let detach: (() => void) | null = null;
    let timer = 0;
    const stop = (): void => {
      window.clearInterval(timer);
      detach?.();
      detach = null;
    };
    return {
      stop,
      sync: () => {
        // A replay has a clock of its own.
        if (!c.settings.get().scales.countdown || c.replay) return stop();
        if (!detach) {
          detach = c.panes.attachPrimitive(MAIN, label);
          timer = window.setInterval(tick, 1000);
        }
        tick();
      },
    };
  }

  /** First row of the order book, followed only while the chart of a coin shows it. A replay has no book. */
  private bestPrices(c: ChartController, changed: () => void): { now(): Top | undefined; sync(): void; stop(): void } {
    let on = '';
    let off: Unsub | null = null;
    const stop = (): void => {
      off?.();
      off = null;
      on = '';
    };
    return {
      stop,
      now: () => (on ? tops.get(on) : undefined),
      sync: () => {
        const { bidAskLabel, bidAskLine } = c.settings.get().scales;
        const want = (bidAskLabel || bidAskLine) && !c.replay && c.info?.symbol === c.symbol && c.info.kind === 'crypto' ? c.symbol : '';
        if (want === on) return;
        stop();
        on = want;
        if (want) off = tops.follow(want, changed);
        changed();
      },
    };
  }

  /** Price before and after regular hours, for a chart that shows regular hours only. A second stream, open just then. */
  private extendedPrice(c: ChartController, clock: () => SessionClock, changed: () => void): { now(): { price: number; phase: 'pre' | 'post' } | null; sync(): void; stop(): void } {
    const id = `${c.id}~ext`;
    let on = '';
    let price: number | null = null;
    /** The quote has that price too where the source of the bars has none of those hours. */
    const quoted = (): number | null => extOf(quotes.get(on))?.price ?? null;
    let offQuote: Unsub | null = null;
    let abort = new AbortController();
    const phase = (): 'pre' | 'post' | null => {
      const p = clock().phase(Date.now() / 1000);
      return p === 'pre' || p === 'post' ? p : null;
    };
    const stop = (): void => {
      if (on) this.api.unsubscribe(id);
      abort.abort();
      offQuote?.();
      offQuote = null;
      on = '';
      price = null;
    };
    const sync = (): void => {
      const { extLabel, extLine } = c.settings.get().scales;
      // Only stocks trade on outside of what their chart shows; a future's own session is the long one.
      const has = c.info?.symbol === c.symbol && c.info.kind === 'stock' && c.info.sessions?.includes('eth') === true;
      const want = !c.replay && has && (extLabel || extLine) && c.session !== 'eth' && phase() !== null ? c.symbol : '';
      if (want === on) return;
      stop();
      changed();
      if (!want) return;
      on = want;
      const { signal } = (abort = new AbortController());
      this.api.subscribe(id, want, '1m', 'eth');
      offQuote = quotes.subscribe([want], () => price === null && changed());
      this.api.bars(want, '1m', { limit: 1, session: 'eth', signal }).then(
        (r) => {
          const at = r.t.at(-1);
          if (signal.aborted || at === undefined || r.session !== 'eth' || clock().phase(at) === 'regular') return;
          price ??= r.c.at(-1) ?? null;
          changed();
        },
        () => undefined, // Without it the label comes with the first live bar.
      );
    };
    const offBar = this.api.onBar((m) => {
      if (!on || m.symbol !== on || m.tf !== '1m' || m.session !== 'eth' || clock().phase(m.t) === 'regular') return;
      price = m.c;
      changed();
    });
    const timer = window.setInterval(sync, 15_000);
    return {
      now: () => {
        const p = phase();
        const now = price ?? quoted();
        return on && now !== null && p ? { price: now, phase: p } : null;
      },
      sync,
      stop: () => {
        window.clearInterval(timer);
        offBar();
        stop();
      },
    };
  }
}
