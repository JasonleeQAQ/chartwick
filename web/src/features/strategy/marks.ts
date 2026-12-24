import type { IPrimitivePaneView, ISeriesPrimitive, Time } from 'lightweight-charts';
import type { ChartController } from '../../chart/controller';
import { bunchMiddle, bunchStood, bunchTarget, drawCount, openBunch, type BunchItem } from '../../chart/events/bunch';
import { MAIN } from '../../chart/panes';
import { HIT, type ChartPlugin } from '../../chart/plugins';
import type { PointerInfo } from '../../chart/pointer';
import { commands } from '../../core/commands';
import { Disposer } from '../../core/events';
import { t } from '../../core/i18n';
import { indicatorsOf } from '../../indicators/manager';
import { shownAt } from '../../indicators/order';
import { h } from '../../ui/dom';
import { money, percent, plain, tone } from './format';
import { tester } from './service';
import type { Trade } from './trades';
import type { StrategyOrder } from './types';
import { view } from './view';

export interface Mark {
  /** Strategy on the chart */
  key: string;
  order: StrategyOrder;
  /** Place among the orders of the strategy */
  n: number;
  x: number;
  y: number;
  /** Where the price was */
  at: number;
  /** Height with its text */
  size: number;
  dir: 1 | -1;
}

const ARROW = 6;
const LINE = 12;
/** Pixels per bar below which marks go without text */
const ROOM = 5;
/** Orders of one side above each other at a bar; more are a number */
const HIGHEST = 4;

export const signedQty = (o: StrategyOrder): string => `${o.side === 'buy' ? '+' : '−'}${plain(Number(o.qty.toPrecision(6)))}`;
export const orderName = (o: StrategyOrder): string => o.comment || o.id || t(o.side === 'buy' ? 'strategy.buy' : 'strategy.sell');
export const markId = (m: { key: string; n: number }): string => `${m.key}/${m.n}`;

type TipLine = [string, string, string?];

/** What the tooltip of an order says. */
export function orderLines(o: StrategyOrder, time: (sec: number) => string): TipLine[] {
  const pnl = o.closes?.reduce((s, c) => s + (c.pnl ?? 0), 0);
  const trades = o.closes?.map((c) => `#${c.trade}`) ?? [];
  return [
    [t('strategy.col.time'), time(o.t)],
    [t('strategy.col.price'), plain(o.price)],
    [t('strategy.col.qty'), signedQty(o)],
    [t('strategy.position'), plain(Number(o.pos.toPrecision(7)))],
    ...(pnl === undefined ? [] : [[t('strategy.closes'), trades.length > 4 ? `${trades.slice(0, 4).join(' ')} …` : trades.join(' ')] as TipLine, [t('strategy.fig.netPnl'), money(pnl, true), tone(pnl)] as TipLine]),
  ];
}

/** Arrows where a strategy's simulated orders filled, lines from entries to exits, and the trade that was picked. */
export class StrategyMarksPlugin implements ChartPlugin {
  readonly id = 'strategy-marks';
  private marks: Mark[] = [];
  /** Those drawn one by one, and those that would cover each other */
  private alone: Mark[] = [];
  private bunches: Mark[][] = [];
  private hovered = '';
  private repaint: (() => void) | null = null;

  /** For menus and tests: what is on the screen */
  list = (): readonly Mark[] => this.marks;
  byId = (id: string): Mark | undefined => this.marks.find((m) => markId(m) === id);

  attach(c: ChartController): () => void {
    const off = new Disposer();
    const m = indicatorsOf(c);
    const tip = h('div', { class: 'st-tip', hidden: true });
    c.root.append(tip);
    const draw = (): void => this.repaint?.();

    const back: IPrimitivePaneView = {
      zOrder: () => 'bottom',
      renderer: () => ({ draw: (target) => target.useMediaCoordinateSpace(({ context: g }) => this.lines(c, g)) }),
    };
    const front: IPrimitivePaneView = {
      zOrder: () => 'top',
      renderer: () => ({
        draw: (target) =>
          target.useMediaCoordinateSpace(({ context: g }) => {
            this.layout(c);
            this.arrows(c, g);
            this.focus(c, g, 'line');
          }),
      }),
    };
    const prim: ISeriesPrimitive<Time> = {
      attached: ({ requestUpdate }) => (this.repaint = requestUpdate),
      detached: () => (this.repaint = null),
      paneViews: () => [back, front],
    };
    const show = (mark: Mark | null): void => {
      const id = mark ? markId(mark) : '';
      if (id !== this.hovered) {
        this.hovered = id;
        draw();
      }
      tip.hidden = !mark;
      if (!mark) return;
      tip.replaceChildren(
        h('b', null, `${orderName(mark.order)} · ${m?.title(mark.key) ?? ''}`),
        h('dl', null, orderLines(mark.order, (sec) => c.formatTime(sec)).flatMap(([k, v, cls]) => [h('dt', null, k), h('dd', { class: cls ?? '' }, v)])),
      );
      const pane = c.panes.rects()[0];
      tip.style.left = `${Math.max(4, Math.min((pane?.left ?? 0) + mark.x + 14, c.root.clientWidth - tip.offsetWidth - 8))}px`;
      tip.style.top = `${Math.max(4, Math.min((pane?.top ?? 0) + mark.y - 20, c.root.clientHeight - tip.offsetHeight - 8))}px`;
    };
    off.add(
      c.panes.attachPrimitive(MAIN, prim),
      view.events.on('changed', draw),
      tester.events.on('focus', draw),
      c.events.on('symbol', () => tester.focus?.chart === c.id && tester.setFocus(null)),
      c.addHitTester({
        order: HIT.line + 2,
        test: (p) => {
          const b = this.findBunch(p);
          if (b) return bunchTarget(() => this.itemsOf(c, b), b.length);
          const x = this.find(p);
          return x && { target: 'strategy.mark', ids: [x.key], data: { order: x.order, mark: markId(x) }, title: orderName(x.order), cursor: 'pointer', open: 'strategy.toTrade' };
        },
      }),
      c.pointer.use(
        {
          hover: (p) => {
            const x = p && this.find(p);
            show(x || null);
            return x || (p && this.findBunch(p)) ? 'pointer' : null;
          },
        },
        { order: HIT.line + 2 },
      ),
      c.events.on('click', (p) => {
        const b = this.findBunch(p);
        if (b) return openBunch(this.itemsOf(c, b), p.clientX, p.clientY);
        // A tap shows what a mouse sees by pointing.
        const x = this.find(p);
        if (p.touch) show(x);
        if (!x && tester.focus?.chart === c.id) tester.setFocus(null);
      }),
      () => tip.remove(),
    );
    if (m) off.add(m.events.on('strategy', draw), m.events.on('changed', draw));
    return () => off.dispose();
  }

  /** The strategies whose orders are drawn. */
  private shown(c: ChartController): Array<{ key: string; orders: StrategyOrder[] }> {
    const m = indicatorsOf(c);
    if (!m || !view.get().marks) return [];
    return m
      .list()
      .filter((i) => shownAt(i, c.tf))
      .flatMap((i) => {
        const orders = m.result(i.key)?.strategy?.orders;
        return orders ? [{ key: i.key, orders }] : [];
      });
  }

  /** Orders of the bars on the screen, as places in the list. */
  private window(c: ChartController, orders: readonly StrategyOrder[], more = 1): [number, number] {
    const { from, to } = c.visibleBars();
    const { bars } = c.data;
    const a = bars[Math.max(0, from - more)]?.srcFrom ?? Infinity;
    const b = bars[Math.min(bars.length - 1, to + more)]?.srcTo ?? -Infinity;
    return [firstFrom(orders, a), firstFrom(orders, b + 1)];
  }

  /** Buys stand below their bar, sales above it, those of one bar behind each other. */
  private layout(c: ChartController): void {
    this.marks = [];
    this.alone = [];
    this.bunches = [];
    const { bars } = c.data;
    if (bars.length === 0) return;
    const v = view.get();
    const { barSpacing } = c.lwc.timeScale().options();
    const roomy = barSpacing >= ROOM;
    // Those a little outside count too: else a bunch at the edge would change while the chart is moved.
    const more = 1 + Math.ceil((ARROW * 8) / barSpacing);
    const text = roomy ? Number(v.names) + Number(v.quantities) : 0;
    const stack = new Map<string, number>();
    for (const { key, orders } of this.shown(c)) {
      const [a, b] = this.window(c, orders, more);
      for (let n = a; n < b; n++) {
        const order = orders[n];
        const index = c.data.indexAt(order.t);
        const bar = bars[index];
        if (!bar || order.t < bars[0].srcFrom) continue;
        const buy = order.side === 'buy';
        const x = c.time.logicalToX(index);
        const edge = c.panes.priceToY(MAIN, buy ? bar.low : bar.high);
        const at = c.panes.priceToY(MAIN, order.price);
        if (x === null || edge === null || at === null) continue;
        const place = `${index}:${order.side}`;
        const used = stack.get(place) ?? 0;
        const size = ARROW * 1.6 + text * LINE + 3;
        stack.set(place, used + size);
        const dir = buy ? 1 : -1;
        this.marks.push({ key, order, n, x, y: edge + dir * (5 + used), at, size, dir });
      }
    }
    ({ alone: this.alone, bunches: this.bunches } = bunchStood(this.marks, ARROW * 2 + 2, HIGHEST));
  }

  private itemsOf(c: ChartController, b: readonly Mark[]): BunchItem[] {
    const css = getComputedStyle(c.root);
    return b
      .slice()
      .sort((x, y) => y.order.t - x.order.t || y.n - x.n)
      .map((m) => {
        const about = { ids: [m.key], data: { order: m.order, mark: markId(m) } };
        return {
          sign: m.dir > 0 ? '↑' : '↓',
          color: css.getPropertyValue(`--st-${m.order.side}`).trim(),
          label: `${orderName(m.order)} ${signedQty(m.order)} @ ${plain(m.order.price)}`,
          hint: c.formatTime(m.order.t),
          menu: { target: 'strategy.mark', chart: c, pane: MAIN, ...about, title: orderName(m.order) },
          open: () => commands.run('strategy.toTrade', { chart: c, ids: about.ids, ...about.data }),
        };
      });
  }

  private findBunch(p: PointerInfo): Mark[] | null {
    if (p.area !== 'pane' || p.pane !== MAIN) return null;
    const near = p.touch ? 16 : 10;
    return this.bunches.find((b) => Math.hypot(p.paneX - bunchMiddle(b).x, p.paneY - bunchMiddle(b).y) <= near) ?? null;
  }

  private arrows(c: ChartController, g: CanvasRenderingContext2D): void {
    if (this.marks.length === 0) return;
    const v = view.get();
    const roomy = c.lwc.timeScale().options().barSpacing >= ROOM;
    const css = getComputedStyle(c.root);
    const colour = { buy: css.getPropertyValue('--st-buy').trim(), sell: css.getPropertyValue('--st-sell').trim() };
    const { bg, text } = c.palette();
    g.font = `11px ${css.fontFamily}`;
    g.textAlign = 'center';
    g.lineJoin = 'round';
    for (const b of this.bunches) {
      // Where each of them filled is still to be seen.
      g.fillStyle = colour[b[0].order.side];
      for (const m of b) g.fillRect(m.x - 3, Math.round(m.at) - 1, 6, 2);
      drawCount(g, bunchMiddle(b), b.length, { color: colour[b[0].order.side], bg });
    }
    for (const m of this.alone) {
      const { dir } = m;
      const on = markId(m) === this.hovered;
      g.fillStyle = colour[m.order.side];
      g.strokeStyle = on ? text : bg;
      g.lineWidth = on ? 2 : 1;
      g.beginPath();
      g.moveTo(m.x, m.y);
      g.lineTo(m.x + ARROW, m.y + dir * ARROW * 1.6);
      g.lineTo(m.x - ARROW, m.y + dir * ARROW * 1.6);
      g.closePath();
      g.stroke();
      g.fill();
      // A notch where the order filled.
      g.fillRect(m.x - 4, Math.round(m.at) - 1, 8, 2);
      if (!roomy) continue;
      const lines = [...(v.names ? [orderName(m.order)] : []), ...(v.quantities ? [signedQty(m.order)] : [])];
      g.textBaseline = dir > 0 ? 'top' : 'bottom';
      lines.forEach((line, i) => {
        const y = m.y + dir * (ARROW * 1.6 + 2 + (dir > 0 ? i : lines.length - 1 - i) * LINE);
        const cut = line.length > 18 ? `${line.slice(0, 17)}…` : line;
        // On any background: a rim in the colour of the chart.
        g.strokeStyle = bg;
        g.lineWidth = 3;
        g.strokeText(cut, m.x, y);
        g.fillStyle = text;
        g.fillText(cut, m.x, y);
      });
    }
  }

  private lines(c: ChartController, g: CanvasRenderingContext2D): void {
    const place = (time: number, price: number | null) => pointOf(c, time, price);
    const css = getComputedStyle(c.root);
    const ink = (name: string): string => css.getPropertyValue(name).trim();
    if (view.get().lines) {
      const [up, down] = [ink('--up'), ink('--down')];
      const last = c.data.bars[Math.min(c.data.length - 1, c.visibleBars().to + 1)]?.srcTo ?? 0;
      g.lineWidth = 1;
      g.setLineDash([3, 3]);
      for (const { orders } of this.shown(c)) {
        const [a] = this.window(c, orders);
        for (let n = a; n < orders.length; n++) {
          const o = orders[n];
          // An exit beyond the right edge may belong to an entry on the screen, but not for ever.
          if (o.t > last && n > a + 400) break;
          for (const x of o.closes ?? []) {
            if (x.t > last) continue;
            const from = place(x.t, x.price);
            const to = place(o.t, o.price);
            if (!from || !to) continue;
            g.strokeStyle = x.pnl >= 0 ? up : down;
            g.beginPath();
            g.moveTo(...from);
            g.lineTo(...to);
            g.stroke();
          }
        }
      }
      g.setLineDash([]);
    }
    this.focus(c, g, 'band');
  }

  /** The picked trade: a band from entry to exit in the colour of its result. */
  private focus(c: ChartController, g: CanvasRenderingContext2D, part: 'band' | 'line'): void {
    const f = tester.focus;
    if (!f || f.chart !== c.id || f.symbol !== c.symbol) return;
    const x: Trade = f.trade;
    const css = getComputedStyle(c.root);
    const ink = (name: string): string => css.getPropertyValue(name).trim();
    const a = pointOf(c, x.entryT, x.entry);
    const b = pointOf(c, x.exitT, x.exit);
    if (!a || !b) return;
    const won = (x.pnl ?? 0) >= 0;
    const left = Math.min(a[0], b[0]) - 4;
    if (part === 'band') {
      g.fillStyle = ink(won ? '--up-soft' : '--down-soft');
      g.fillRect(left, 0, Math.max(8, Math.abs(b[0] - a[0]) + 8), 10_000);
      return;
    }
    g.strokeStyle = ink(won ? '--up' : '--down');
    g.lineWidth = 2;
    g.beginPath();
    g.moveTo(...a);
    g.lineTo(...b);
    g.stroke();
    for (const [px, py] of [a, b]) {
      g.beginPath();
      g.arc(px, py, 4, 0, Math.PI * 2);
      g.fillStyle = c.palette().bg;
      g.fill();
      g.stroke();
    }
    g.font = `600 11px ${css.fontFamily}`;
    g.textBaseline = 'top';
    g.textAlign = 'left';
    // At the foot of the pane: the legend is at its top.
    const pane = c.panes.rects()[0];
    if (!pane || Math.max(a[0], b[0]) < 0 || left > pane.width) return;
    const words = `#${x.no} ${money(x.pnl, true)} (${percent(x.pct, true)})`;
    g.strokeStyle = c.palette().bg;
    g.lineWidth = 3;
    const wx = Math.max(4, Math.min(left + 4, pane.width - g.measureText(words).width - 4));
    const wy = pane.height - 44;
    g.strokeText(words, wx, wy);
    g.fillStyle = c.palette().text;
    g.fillText(words, wx, wy);
  }

  private find(p: PointerInfo): Mark | null {
    if (p.area !== 'pane' || p.pane !== MAIN) return null;
    const near = p.touch ? 12 : 3;
    for (let i = this.alone.length - 1; i >= 0; i--) {
      const m = this.alone[i];
      const dy = (p.paneY - m.y) * (m.order.side === 'buy' ? 1 : -1);
      if (Math.abs(p.paneX - m.x) <= ARROW + near && dy >= -near && dy <= Math.max(m.size, ARROW * 1.6) + near) return m;
    }
    return null;
  }
}

/** Where a price at a time is in the main pane. */
function pointOf(c: ChartController, time: number, price: number | null): [number, number] | null {
  if (price === null) return null;
  const l = c.data.indexOfSource(time) ?? c.time.timeToLogical(time);
  const x = l === null ? null : c.time.logicalToX(l);
  const y = c.panes.priceToY(MAIN, price);
  return x === null || y === null ? null : [x, y];
}

/** Place of the first order at or after t. */
function firstFrom(orders: readonly StrategyOrder[], t: number): number {
  let lo = 0;
  let hi = orders.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (orders[mid].t < t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Tells the tester when the strategies of a chart change, and opens it for one the user has just added. */
export class StrategyWatchPlugin implements ChartPlugin {
  readonly id = 'strategy-watch';

  constructor(private readonly added: (key: string, c: ChartController) => void) {}

  attach(c: ChartController): (() => void) | void {
    const m = indicatorsOf(c);
    if (!m) return;
    // Also those that were there before this came: they are stored ones, not new.
    const known = new Set([...(c.initial.indicators ?? []), ...m.list()].map((i) => i.key));
    c.legend.refresh();
    const off = [
      m.events.on('changed', () => {
        // A key that is free again goes to the next indicator that is added.
        const here = new Set(m.list().map((i) => i.key));
        for (const key of known) if (!here.has(key)) known.delete(key);
        tester.sync();
      }),
      m.events.on('strategy', (key) => {
        if (!known.has(key)) {
          known.add(key);
          tester.select(c, key);
          this.added(key, c);
        }
        tester.sync();
      }),
      c.events.on('bars', (x) => x.reason === 'replay' && tester.cut(c)),
      c.events.on('status', (x) => x.state === 'loading' && c.replay && tester.cut(c)),
    ];
    return () => off.forEach((f) => f());
  }
}

