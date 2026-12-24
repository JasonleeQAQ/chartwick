import type { IPriceLine, ISeriesPrimitive, Time } from 'lightweight-charts';
import type { ChartController } from '../../chart/controller';
import { MAIN } from '../../chart/panes';
import { lineStyle } from '../../chart/theme';
import { Disposer } from '../../core/events';
import { t } from '../../core/i18n';
import { h, setText } from '../../ui/dom';
import { formatQty, signedMoney, typeText } from './format';
import { BLUE, GREEN, RED } from './items';
import { followRate, rateOf, toMarket } from './market';
import { pnl, signOf } from './math';
import type { Facts, OrderRequest, Side } from './types';

/** A price of an order that is still being filled in. */
export interface DraftLine {
  key: string;
  price: number;
  color: string;
  text: string;
  /** Only what a field stands for can be moved. */
  fixed?: boolean;
}

/** What an order would put on the chart; one at the market has only its exits. */
export function draftLines(r: OrderRequest, facts: Facts, entry: number, currency: string): DraftLine[] {
  const colorOf = (side: Side): string => (side === 'buy' ? BLUE : RED);
  const word = (x: Pick<OrderRequest, 'side' | 'type' | 'qty'>): string => `${t(`paper.${x.side}`)} ${typeText(x).toLowerCase()} ${formatQty(x.qty)}`;
  const lines: DraftLine[] = [];
  if (r.stop) lines.push({ key: 'stop', price: r.stop, color: colorOf(r.side), text: word(r) });
  if (r.limit) lines.push({ key: 'limit', price: r.limit, color: colorOf(r.side), text: r.stop ? t('paper.type.limit') : word(r) });
  r.levels?.forEach((l, i) => {
    const qty = (r.qty * l.percent * signOf(r.side)) / 100;
    for (const k of ['tp', 'sl'] as const) {
      const price = l[k];
      if (price) lines.push({ key: `${k}${i}`, price, color: k === 'tp' ? GREEN : RED, text: `${t(`paper.${k}Short`)} ${signedMoney(pnl(facts, qty, entry, price), currency)}` });
    }
  });
  const other = r.oco?.limit ?? r.oco?.stop;
  if (r.oco && other) lines.push({ key: 'oco', price: other, color: colorOf(r.oco.side), text: `${word(r.oco)} · OCO`, fixed: true });
  return lines;
}

interface Shown {
  line: IPriceLine;
  el: HTMLElement;
  at: DraftLine;
}

/**
 * The order of an open ticket on the chart behind it, before it is sent. The ticket lies over the page, so the labels lie on
 * its own ground, where a press outside would close it, and follow the chart. Pulling one fills in the field.
 */
export class Projection {
  private readonly off = new Disposer();
  private readonly lines = new Map<string, Shown>();
  private readonly series;

  constructor(
    private readonly c: ChartController,
    private readonly symbol: string,
    private readonly ground: HTMLElement,
    private readonly pulled: (key: string, price: number) => void,
  ) {
    this.series = c.mainSeries();
    const prim: ISeriesPrimitive<Time> = { updateAllViews: () => this.place() };
    const again = (): void => this.place();
    this.off.add(c.panes.attachPrimitive(MAIN, prim), followRate(c, () => this.draw([...this.lines.values()].map((x) => x.at))));
    this.off.listen(window, 'resize', again);
  }

  draw(list: readonly DraftLine[]): void {
    const rate = rateOf(this.c, this.symbol);
    const wanted = rate ? list.filter((l) => l.price > 0) : [];
    for (const [key, x] of this.lines) {
      if (wanted.some((l) => l.key === key)) continue;
      this.remove(x);
      this.lines.delete(key);
    }
    for (const l of wanted) {
      const x = this.lines.get(l.key) ?? this.make(l);
      x.at = l;
      x.line.applyOptions({ price: l.price * (rate ?? 1), color: l.color });
      x.el.style.setProperty('--line', l.color);
      setText(x.el, l.text);
    }
    this.place();
  }

  private make(l: DraftLine): Shown {
    const line = this.series.createPriceLine({ price: l.price, color: l.color, lineWidth: 1, lineStyle: lineStyle('dashed'), axisLabelVisible: true, title: '' });
    const el = h('div', { class: `paper-draft${l.fixed ? ' fixed' : ''}`, 'aria-hidden': 'true', data: { draft: l.key } });
    const x: Shown = { line, el, at: l };
    let off: number | null = null;
    el.addEventListener('pointerdown', (ev) => {
      if (ev.button !== 0 || x.at.fixed) return;
      // The field keeps the focus.
      ev.preventDefault();
      const r = el.getBoundingClientRect();
      off = r.top + r.height / 2 - ev.clientY;
      el.setPointerCapture(ev.pointerId);
    });
    el.addEventListener('pointermove', (ev) => {
      if (off === null) return;
      const { paneY } = this.c.pointer.locate(ev.clientX, ev.clientY + off, ev);
      const at = this.c.panes.yToPrice(MAIN, paneY);
      const price = at === null ? null : toMarket(this.c, this.symbol, at);
      if (price !== null && price > 0) this.pulled(x.at.key, price);
    });
    const end = (): void => void (off = null);
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
    this.ground.prepend(el);
    this.lines.set(l.key, x);
    return x;
  }

  private place(): void {
    const pane = this.c.panes.rects()[0];
    const root = this.c.root.getBoundingClientRect();
    const rate = rateOf(this.c, this.symbol);
    for (const { el, at } of this.lines.values()) {
      const y = rate && pane ? this.c.panes.priceToY(MAIN, at.price * rate) : null;
      el.hidden = y === null || !pane || y < 0 || y > pane.height;
      if (y === null || !pane) continue;
      el.style.left = `${root.left + pane.left + 12}px`;
      el.style.top = `${Math.round(root.top + pane.top + y - 11)}px`;
    }
  }

  private remove(x: Shown): void {
    // Lines of an earlier main series went with it.
    if (this.series === this.c.mainSeries()) this.series.removePriceLine(x.line);
    x.el.remove();
  }

  destroy(): void {
    this.off.dispose();
    this.lines.forEach((x) => this.remove(x));
    this.lines.clear();
  }
}
