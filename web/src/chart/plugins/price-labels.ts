import type { IPriceLine, ISeriesPrimitive, Time } from 'lightweight-charts';
import { t } from '../../core/i18n';
import type { Unsub } from '../../core/events';
import { perFrame } from '../../core/scheduler';
import { contrastText } from '../../ui/color';
import { quotes } from '../../net/market';
import { tops } from '../../net/top-prices';
import { extOf } from '../../net/quotes';
import type { Top } from '../../net/tops';
import type { ChartController } from '../controller';
import type { DisplayBar } from '../data';
import type { MarketApi } from '../loader';
import { MAIN } from '../panes';
import type { ChartPlugin } from '../plugins';
import { clockOf, countdownText, previousClose, type SessionClock } from '../sessions';
import { lineStyle } from '../theme';
import type { AnySeries } from '../types/registry';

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

/** The label of the time left has the colour of the bar, and letters that can be read on it. */
export function countdownColors(bar: { open: number; close: number } | null | undefined, s: { up: string; down: string }): { back: string; text: string } {
  const back = bar && bar.close < bar.open ? s.down : s.up;
  return { back, text: contrastText(back) };
}

const PRE = '#fb8c00';
const POST = '#2962ff';
const BID = '#2962ff';
const ASK = '#ef5350';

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

    const draw = perFrame(() => {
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

    const countdown = this.countdown(c, () => clock);
    const settle = (): void => {
      draw();
      countdown.sync();
      extended.sync();
      book.sync();
    };
    const off = [
      ...(['bars', 'range', 'type', 'theme'] as const).map((k) => c.events.on(k, draw)),
      c.events.on('info', (info) => {
        clock = clockOf(info);
        settle();
      }),
      ...(['settings', 'symbol', 'tf', 'status'] as const).map((k) => c.events.on(k, settle)),
    ];
    settle();
    return () => {
      draw.cancel();
      off.forEach((f) => f());
      countdown.stop();
      extended.stop();
      book.stop();
    };
  }

  /** Time left of the newest bar, in a label under the one of the last price. */
  private countdown(c: ChartController, clock: () => SessionClock): { sync(): void; stop(): void } {
    let update: (() => void) | null = null;
    let text: string | null = null;
    const colors = (): { back: string; text: string } => countdownColors(c.data.last, c.settings.get().symbol);
    /** Aligned, it is the first one below the last price and is moved right under it; else it has to stand there by itself. */
    const below = (): number => (c.settings.get().scales.alignLabels ? 0.5 : c.settings.get().canvas.fontSize + 7);
    // One list for good: the chart keeps in it where it moved the label so that none covers another.
    const axis = [
      {
        coordinate: () => (c.panes.priceToY(MAIN, c.data.last?.close ?? 0) ?? -100) + below(),
        text: () => text ?? '',
        textColor: () => colors().text,
        backColor: () => colors().back,
        visible: () => text !== null,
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
      const next = b && !c.data.hasNewer && !c.replay ? countdownText(clock().barEnd(b.srcTo, c.tf, c.session ?? c.info?.defaultSession), Date.now() / 1000) : null;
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
