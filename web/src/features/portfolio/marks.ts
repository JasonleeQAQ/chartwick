import type { IPrimitivePaneView, ISeriesPrimitive, Time } from 'lightweight-charts';
import type { ChartController } from '../../chart/controller';
import { dateStart, placeAt, placeOf } from '../../chart/events/marks';
import { MAIN } from '../../chart/panes';
import { HIT } from '../../chart/plugins';
import type { PointerInfo } from '../../chart/pointer';
import { Disposer } from '../../core/events';
import { isIntraday } from '../../core/time';
import { h } from '../../ui/dom';
import '../paper/paper.css';
import '../strategy/strategy.css';
import './portfolio.css';
import { useActions } from './actions';
import { isTrade } from './model';
import { portfolios } from './store';
import { exact, txText } from './text';
import type { Tx } from './types';

interface Mark {
  portfolio: string;
  name: string;
  tx: Tx;
  up: boolean;
  x: number;
  y: number;
}

const SIZE = 7;
const isIn = (type: Tx['type']): boolean => type === 'buy' || type === 'cover';

/** Triangles where a portfolio bought and sold: below the bar and pointing up for a purchase, above it for a sale. */
export class TradeMarks {
  private marks: Mark[] = [];
  private trades: Array<{ portfolio: string; name: string; tx: Tx }> = [];
  private selected = '';
  private repaint: (() => void) | null = null;
  private readonly off = new Disposer();
  private readonly tip = h('div', { class: 'paper-tip pf-tip', hidden: true });

  constructor(private readonly c: ChartController) {
    c.root.append(this.tip);
    const view: IPrimitivePaneView = {
      zOrder: () => 'top',
      renderer: () => ({ draw: (target) => (this.layout(), target.useMediaCoordinateSpace(({ context }) => this.draw(context))) }),
    };
    const prim: ISeriesPrimitive<Time> = { attached: ({ requestUpdate }) => (this.repaint = requestUpdate), detached: () => (this.repaint = null), paneViews: () => [view] };
    const load = (): void => {
      this.trades = portfolios.list().flatMap(({ id, data }) => data.txs.filter((x) => x.symbol === c.symbol && isTrade(x.type)).map((tx) => ({ portfolio: id, name: data.name, tx })));
      this.repaint?.();
    };
    this.off.add(
      useActions(),
      c.panes.attachPrimitive(MAIN, prim),
      portfolios.events.on('changed', load),
      c.events.on('symbol', load),
      c.addHitTester({
        order: HIT.line + 1,
        test: (p) => {
          const m = this.find(p);
          return m && { target: 'portfolio.mark', ids: [m.tx.id], data: { portfolio: m.portfolio, tx: m.tx.id }, title: `${m.name} · ${txText(m.tx)}`, cursor: 'pointer', open: 'portfolio.tx.edit' };
        },
      }),
      c.pointer.use({ hover: (p) => {
        const m = p && this.find(p);
        this.show(m || null);
        return m ? 'pointer' : null;
      } }, { order: HIT.line + 1 }),
      c.events.on('click', (p) => p.touch && this.show(this.find(p))),
      () => this.tip.remove(),
    );
    load();
    void portfolios.load().catch(() => undefined);
  }

  list = (): readonly Mark[] => this.marks;

  destroy(): void {
    this.off.dispose();
  }

  private show(m: Mark | null): void {
    const key = m ? `${m.portfolio} ${m.tx.id}` : '';
    if (key !== this.selected) {
      this.selected = key;
      this.repaint?.();
    }
    this.tip.hidden = !m;
    if (!m) return;
    const { c, tip } = this;
    tip.replaceChildren(h('b', null, txText(m.tx)), h('div', { class: 'muted' }, `${m.name} · ${m.tx.date}${m.tx.fee ? ` · ${exact(m.tx.fee)}` : ''}`), m.tx.note ? h('div', { class: 'pf-tip-note' }, m.tx.note) : '');
    const pane = c.panes.rects()[0];
    tip.style.left = `${Math.max(4, Math.min((pane?.left ?? 0) + m.x + 12, c.root.clientWidth - tip.offsetWidth - 8))}px`;
    tip.style.top = `${Math.max(4, Math.min((pane?.top ?? 0) + m.y - 20, c.root.clientHeight - tip.offsetHeight - 8))}px`;
  }

  private draw(g: CanvasRenderingContext2D): void {
    const { bg, text } = this.c.palette();
    const css = getComputedStyle(this.c.root);
    for (const m of this.marks) {
      const dir = m.up ? 1 : -1;
      const on = this.selected === `${m.portfolio} ${m.tx.id}`;
      g.beginPath();
      g.moveTo(m.x, m.y);
      g.lineTo(m.x - SIZE, m.y + dir * SIZE * 1.5);
      g.lineTo(m.x + SIZE, m.y + dir * SIZE * 1.5);
      g.closePath();
      g.fillStyle = css.getPropertyValue(m.up ? '--st-buy' : '--st-sell').trim();
      g.fill();
      g.lineWidth = on ? 2 : 1;
      g.strokeStyle = on ? text : bg;
      g.stroke();
    }
  }

  /** Where the marks are now; those of one bar stand above each other. */
  private layout(): void {
    const { c } = this;
    this.marks = [];
    const { bars } = c.data;
    if (bars.length === 0 || this.trades.length === 0) return;
    const times = bars.map((b) => b.srcFrom);
    const zone = c.info?.timezone ?? c.zone();
    const { from, to } = c.visibleBars();
    const stack = new Map<string, number>();
    for (const t of this.trades) {
      const start = dateStart(t.tx.date, zone);
      if (c.replay && start >= c.replay.time) continue;
      const index = t.tx.at !== undefined && isIntraday(c.tf) ? placeAt(times, t.tx.at, c.tf) : placeOf(times, start, c.tf);
      if (index === null || index < from - 1 || index > to + 1) continue;
      const bar = bars[Math.min(index, bars.length - 1)];
      const up = isIn(t.tx.type);
      const x = c.time.logicalToX(index);
      const y = c.panes.priceToY(MAIN, up ? bar.low : bar.high);
      if (x === null || y === null) continue;
      const key = `${index}:${up}`;
      const place = stack.get(key) ?? 0;
      stack.set(key, place + 1);
      this.marks.push({ ...t, up, x, y: y + (up ? 1 : -1) * (6 + place * (SIZE * 1.5 + 3)) });
    }
  }

  private find(p: PointerInfo): Mark | null {
    if (p.area !== 'pane' || p.pane !== MAIN) return null;
    const near = p.touch ? 14 : 4;
    return (
      [...this.marks].reverse().find((m) => {
        const dy = (p.paneY - m.y) * (m.up ? 1 : -1);
        return Math.abs(p.paneX - m.x) <= SIZE + near && dy >= -near && dy <= SIZE * 1.5 + near;
      }) ?? null
    );
  }
}
