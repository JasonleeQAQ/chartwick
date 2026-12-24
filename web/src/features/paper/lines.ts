import type { IPriceLine, ISeriesPrimitive, Time } from 'lightweight-charts';
import type { ChartController } from '../../chart/controller';
import { MAIN } from '../../chart/panes';
import { HIT, type ChartPlugin, type InPicture } from '../../chart/plugins';
import type { PointerInfo } from '../../chart/pointer';
import { addChartOptions, sharedOptions } from '../../chart/settings-tabs';
import { FONT, lineStyle } from '../../chart/theme';
import type { AnySeries } from '../../chart/types/registry';
import { commands } from '../../core/commands';
import { Disposer } from '../../core/events';
import { perFrame } from '../../core/scheduler';
import { t } from '../../core/i18n';
import { session } from '../../drawing/session';
import { h, isPhone, setText } from '../../ui/dom';
import { onEscape } from '../../ui/escape';
import { icon } from '../../ui/icons';
import { attempt } from './actions';
import { formatQty, pnlText, tone, typeText } from './format';
import { ALIGN, clearOf, GREEN, labelPlaces, lineItems, RED, type LineItem, type PaperLineData } from './items';
import { followRate, ownText, rateOf, symbolsOn, toMarket } from './market';
import { exitKind, levelsOf, orderPrice, partnerOf, pnl, shiftOrder, sideOf, withExit } from './math';
import { options } from './options';
import { paper } from './service';
import type { Level, PaperAccount } from './types';

sharedOptions.set('paperButtons', { dflt: !isPhone(), get: () => options.flag('buttons'), set: (on) => options.setFlag('buttons', on) });
sharedOptions.set('paperUnit', { get: options.unit, set: options.setUnit });
for (const [name, flag] of [['paperToast', 'toast'], ['paperSound', 'sound'], ['paperSpread', 'spread']] as const) sharedOptions.set(name, { get: () => options.flag(flag), set: (on) => options.setFlag(flag, on) });
addChartOptions('trading', [
  { kind: 'bool', key: 'shared.paperButtons', label: 'paper.buttons' },
  { kind: 'bool', key: 'trading.orders', label: 'paper.lines.orders' },
  { kind: 'bool', key: 'trading.positions', label: 'paper.lines.positions' },
  { kind: 'bool', key: 'trading.executions', label: 'paper.marks' },
  { kind: 'bool', key: 'trading.reverse', label: 'paper.reverseButton' },
  { kind: 'select', key: 'trading.align', label: 'paper.align', choices: ALIGN.map((value) => ({ value, label: `paper.align.${value}` })) },
  { kind: 'bool', key: 'trading.pictures', label: 'paper.pictures' },
  { kind: 'bool', key: 'shared.paperSpread', label: 'paper.spread' },
  { kind: 'select', key: 'shared.paperUnit', label: 'paper.unit', choices: (['money', 'ticks', 'percent'] as const).map((value) => ({ value, label: `paper.unit.as${value.charAt(0).toUpperCase()}${value.slice(1)}` })) },
  { kind: 'bool', key: 'shared.paperToast', label: 'paper.toast', group: 'paper.set.told' },
  { kind: 'bool', key: 'shared.paperSound', label: 'paper.sound' },
]);

interface Line {
  item: LineItem;
  line: IPriceLine;
  el: HTMLElement;
  text: HTMLElement;
  value: HTMLElement;
  /** In the money of the market, as all prices here; the chart may show another */
  price: number;
  y: number | null;
}

interface Drag {
  item: LineItem;
  /** A take-profit or stop-loss pulled out of this line */
  pull: boolean;
  kind?: 'tp' | 'sl';
  price: number;
  y: number;
  /** From the pointer to the line */
  off: number;
  moved: boolean;
  shift: boolean;
}

const HEIGHT = 22;
/** On a chart as narrow as a phone the labels reach into the legend, which could then be read as little as they. */
const NARROW = 560;

/** Orders, positions and their exits as lines with buttons; dragging a line changes the order. */
export class PaperLinesPlugin implements ChartPlugin {
  readonly id = 'paper-lines';
  private c!: ChartController;
  private lines: Line[] = [];
  private series: AnySeries | null = null;
  private drag: Drag | null = null;
  private ghost: Line | null = null;
  private readonly layer = h('div', { class: 'paper-lines' });
  /** Asks Lightweight Charts for a frame, in which the labels are put in place */
  private repaint: (() => void) | null = null;

  /** For tests and other features. */
  items = (): readonly LineItem[] => this.lines.map((l) => l.item);

  /** With what is written on the lines, or without the lines. */
  picture(): InPicture {
    if (!this.c.settings.get().trading.pictures) {
      for (const l of this.lines) l.line.applyOptions({ lineVisible: false, axisLabelVisible: false });
      return { done: () => this.lines.forEach((l) => this.put(l, l.price)) };
    }
    return {
      paint: (ctx) => {
        const root = this.c.root.getBoundingClientRect();
        ctx.font = `12px ${FONT}`;
        ctx.textBaseline = 'middle';
        for (const l of this.lines) {
          if (l.el.hidden) continue;
          const style = getComputedStyle(l.el);
          for (const [el, back] of [[l.text, l.item.color], [l.value, style.backgroundColor]] as const) {
            const r = el.getBoundingClientRect();
            if (!el.textContent || r.width === 0) continue;
            ctx.fillStyle = back;
            ctx.fillRect(r.left - root.left, r.top - root.top, r.width, r.height);
            ctx.fillStyle = getComputedStyle(el).color;
            ctx.fillText(el.textContent, r.left - root.left + 7, r.top - root.top + r.height / 2);
          }
        }
      },
    };
  }

  attach(c: ChartController): () => void {
    this.c = c;
    const off = new Disposer();
    c.root.append(this.layer);
    const prim: ISeriesPrimitive<Time> = {
      attached: ({ requestUpdate }) => (this.repaint = requestUpdate),
      detached: () => (this.repaint = null),
      // Runs with every frame of the chart, whatever moved the scale.
      updateAllViews: () => this.place(),
    };
    const draw = (): void => this.draw();
    const values = (): void => this.values();
    off.add(
      c.panes.attachPrimitive(MAIN, prim),
      paper.events.on('changed', draw),
      paper.events.on('prices', values),
      followRate(c, () => this.rated()),
      c.events.on('bars', (x) => x.reason === 'live' && values()),
      ...(['symbol', 'type', 'settings', 'theme', 'info'] as const).map((k) => c.events.on(k, draw)),
      c.events.on('panes', () => this.place()),
      options.onUnit(values),
      options.onFlag('hide', draw),
      options.onFlag('spread', () => this.place()),
      c.addHitTester({
        order: HIT.line - 1,
        test: (p) => {
          const l = this.find(p);
          return (
            l && {
              target: l.item.kind === 'position' ? 'positionLine' : 'orderLine',
              ids: [l.item.key],
              data: this.data(l.item),
              title: l.text.textContent ?? '',
              cursor: 'ns-resize',
              open: l.item.kind === 'position' ? 'paper.protect' : 'paper.modify',
            }
          );
        },
      }),
      // Shift takes the exits along; pressed anywhere else it is the ruler, which would come first.
      c.pointer.use({ ...this.dragging, down: (p) => p.shift && !session.tool && this.press(p) }, { order: -1 }),
      c.pointer.use(
        {
          ...this.dragging,
          clicks: true,
          down: (p) => this.press(p),
          hover: (p) => {
            const l = p && this.find(p);
            const group = l?.item.order && !l.item.order.role ? l.item.order.group : undefined;
            for (const x of this.lines) {
              x.el.classList.toggle('hover', x === l);
              x.el.classList.toggle('pair', x !== l && Boolean(group) && x.item.order?.group === group && x.item.order?.id !== l?.item.order?.id);
            }
            return l ? 'ns-resize' : null;
          },
        },
        { order: HIT.line - 1 },
      ),
      () => this.rated.cancel(),
      () => this.clear(),
      () => this.layer.remove(),
    );
    this.draw();
    return () => off.dispose();
  }

  private readonly dragging = {
    escape: true,
    move: (p: PointerInfo): void => this.move(p.paneY, p.shift),
    up: (): void => this.end(),
    cancel: (): void => this.cancel(),
  };

  private press(p: PointerInfo): boolean {
    // A finger must be on the label: elsewhere on the line it scrolls the chart.
    const l = p.button === 0 ? this.find(p, p.touch) : null;
    if (!l || (l.item.order?.type === 'trailing' && l.item.kind === 'order')) return false;
    this.begin(l.item, p.paneY, l.item.kind === 'position');
    return true;
  }

  private account = (): PaperAccount | null => paper.forChart(this.c);

  private data(i: LineItem): PaperLineData {
    return { account: this.account()?.id ?? '', symbol: i.symbol, order: i.order?.id, field: i.field, level: i.level, kind: i.kind };
  }

  private clear(): void {
    // Lines of an earlier main series went with it.
    if (this.series === this.c.mainSeries()) for (const l of this.lines) this.series.removePriceLine(l.line);
    for (const l of this.lines) l.el.remove();
    this.lines = [];
  }

  /** The lines changed while one of them was held. */
  private late = false;

  private draw(): void {
    // New labels would take the pressed one away from under the pointer, and the drag or the click with it.
    this.late = this.drag !== null;
    if (this.late) return;
    this.clear();
    this.series = this.c.mainSeries();
    const a = this.account();
    const { orders, positions } = this.c.settings.get().trading;
    if (a && !options.flag('hide')) this.lines = symbolsOn(this.c).flatMap((symbol) => lineItems(a, symbol, { orders, positions })).map((item) => this.make(item));
    this.values();
    this.place();
    this.repaint?.();
  }

  /** Where a price of a market is on the chart, which may show it in another currency. */
  private onChart(symbol: string, price: number): number | null {
    const rate = rateOf(this.c, symbol);
    return rate && price * rate;
  }

  private put(l: Line, price: number): void {
    l.price = price;
    const at = this.onChart(l.item.symbol, price);
    // Nothing to stand at while a rate is not known.
    l.line.applyOptions({ price: at ?? 0, lineVisible: at !== null, axisLabelVisible: at !== null });
  }

  private readonly rated = perFrame(() => {
    for (const l of this.lines) this.put(l, l.price);
    this.values();
    this.place();
  });

  private make(item: LineItem): Line {
    const line = this.c.mainSeries().createPriceLine({
      id: `paper:${item.key}`,
      price: this.onChart(item.symbol, item.price) ?? 0,
      color: item.color,
      lineWidth: 1,
      lineStyle: lineStyle(item.kind === 'position' ? 'solid' : item.kind === 'level' ? 'dotted' : 'dashed'),
      axisLabelVisible: true,
      title: '',
    });
    const text = h('span', { class: 'paper-line-text' });
    const value = h('span', { class: 'paper-line-value' });
    const el = h('div', { class: `paper-line ${item.kind}`, style: { '--line': item.color }, data: { line: item.key } }, text, value, this.buttons(item));
    this.layer.append(el);
    return { item, line, el, text, value, price: item.price, y: null };
  }

  private buttons(item: LineItem): HTMLElement | null {
    const btn = (name: string, tip: string, content: Node | string, run: () => void): HTMLButtonElement =>
      h('button', { type: 'button', class: 'paper-line-btn', tip, data: { action: name, overChart: '' }, on: { click: run } }, content);
    const arg = { chart: this.c, data: this.data(item) };
    const run = (id: string) => (): void => commands.run(id, arg);
    const cross = (id: string, tip: string): HTMLButtonElement => btn('close', t(tip), icon('x'), run(id));
    const pulls = (id: string): HTMLButtonElement[] =>
      (['tp', 'sl'] as const).map((kind) => {
        const b = btn(kind, `${t(`paper.${kind}`)}: ${t('paper.dragExit')}`, t(`paper.${kind}Short`), () => {
          if (!this.pulled) commands.run(id, arg);
        });
        this.pullable(b, item, kind);
        return b;
      });
    if (item.kind === 'position') return h('span', { class: 'paper-line-btns' }, pulls('paper.protect'), this.c.settings.get().trading.reverse ? btn('reverse', t('paper.reverse'), icon('reverse'), run('paper.reverse')) : null, cross('paper.close', 'paper.close'));
    if (item.kind === 'level') return h('span', { class: 'paper-line-btns' }, cross('paper.cancel', 'common.remove'));
    const entry = item.order && !item.order.role && !item.key.endsWith(':limit');
    return h('span', { class: 'paper-line-btns' }, entry ? pulls('paper.modify') : null, item.key.endsWith(':limit') ? null : cross('paper.cancel', 'paper.cancel'));
  }

  // --- Dragging -------------------------------------------------------------------

  /** The last press on a TP or SL button became a drag: the click after it does not count. */
  private pulled = false;

  /** Dragging the TP or SL button of a line sets one. */
  private pullable(b: HTMLElement, item: LineItem, kind: 'tp' | 'sl'): void {
    const y = (ev: PointerEvent): number => this.c.pointer.locate(ev.clientX, ev.clientY, ev).paneY;
    let on = false;
    let deaf: (() => void) | null = null;
    const give = (): void => {
      deaf?.();
      if (on) this.cancel();
      on = false;
    };
    b.addEventListener('pointerdown', (ev) => {
      if (ev.button !== 0) return;
      on = true;
      this.pulled = false;
      this.begin(item, y(ev), true, kind);
      deaf = onEscape(give);
      b.setPointerCapture(ev.pointerId);
    });
    b.addEventListener('pointermove', (ev) => {
      if (!on) return;
      this.move(y(ev), false);
      this.pulled = this.drag?.moved ?? false;
    });
    b.addEventListener('pointerup', () => {
      deaf?.();
      if (on) this.end();
      on = false;
    });
    b.addEventListener('pointercancel', give);
  }

  private begin(item: LineItem, y: number, pull: boolean, kind?: 'tp' | 'sl'): void {
    // A label may stand off its line to leave room for others: the line moves as far as the pointer.
    const off = pull ? 0 : (this.yOf(item, item.price) ?? y) - y;
    this.drag = { item, pull, kind, price: item.price, y, off, moved: false, shift: false };
  }

  private onTick(item: LineItem, price: number): number {
    const at = this.onChart(item.symbol, price);
    return (at === null ? null : toMarket(this.c, item.symbol, at)) ?? price;
  }

  private yOf(item: LineItem, price: number): number | null {
    const at = this.onChart(item.symbol, price);
    return at === null ? null : this.c.panes.priceToY(MAIN, at);
  }

  private side(item: LineItem): 'buy' | 'sell' {
    return item.order?.side ?? sideOf(this.account()?.positions[item.symbol]?.qty ?? 1);
  }

  private move(y: number, shift: boolean): void {
    const d = this.drag;
    if (!d || (!d.moved && Math.abs(y - d.y) < 4)) return;
    d.moved = true;
    d.shift = shift;
    const at = this.c.panes.yToPrice(MAIN, y + d.off);
    d.price = (at === null ? null : toMarket(this.c, d.item.symbol, at)) ?? d.price;
    if (d.pull) {
      const a = this.account();
      const ref = d.item.kind === 'position' ? ((a && paper.price(a, d.item.symbol)) ?? d.item.price) : d.item.price;
      const kind = exitKind(this.side(d.item), ref, d.price);
      if (!this.ghost || this.ghost.item.field !== kind) {
        this.dropGhost();
        this.ghost = this.make({ ...d.item, key: 'new', kind: 'level', field: kind, price: d.price, color: kind === 'tp' ? GREEN : RED });
        this.lines.push(this.ghost);
      }
      this.ghost.item.price = d.price;
    } else {
      const by = d.price - d.item.price;
      for (const l of this.lines) {
        const same = l.item.order && l.item.order.id === d.item.order?.id;
        const with_ = same && shift && d.item.kind === 'order' && l.item.key !== d.item.key;
        this.put(l, l.item.key === d.item.key ? d.price : with_ ? this.onTick(l.item, l.item.price + by) : l.item.price);
      }
    }
    if (this.ghost) this.put(this.ghost, d.price);
    this.values();
    this.place();
  }

  private dropGhost(): void {
    if (!this.ghost) return;
    this.c.mainSeries().removePriceLine(this.ghost.line);
    this.ghost.el.remove();
    this.lines = this.lines.filter((l) => l !== this.ghost);
    this.ghost = null;
  }

  private cancel(): void {
    this.drag = null;
    this.dropGhost();
    this.draw();
  }

  private end(): void {
    const d = this.drag;
    this.drag = null;
    this.dropGhost();
    if (!d?.moved) {
      // The click comes after this.
      if (this.late) setTimeout(() => this.layer.isConnected && this.draw());
      return;
    }
    const a = this.account();
    if (!a) return this.draw();
    // Whatever comes of it, the lines show what the server has.
    void attempt(this.commit(a, d)).then(() => this.draw());
  }

  private commit(a: PaperAccount, d: Drag): Promise<unknown> {
    const { item, price } = d;
    // As it is now: another device or a fill may have changed it since the press, and that must not be undone.
    const o = item.order && (a.orders.find((x) => x.id === item.order?.id) ?? item.order);
    const p = a.positions[item.symbol];
    if (d.pull) {
      const ref = item.kind === 'position' ? (paper.price(a, item.symbol) ?? item.price) : item.price;
      const kind = exitKind(this.side(item), ref, price);
      if (item.kind === 'position') return p ? paper.protect(a, item.symbol, withExit(levelsOf(a, p), kind, price)) : Promise.resolve();
      return o ? paper.modify(a, o.id, { levels: withExit(o.levels ?? [], kind, price) }) : Promise.resolve();
    }
    if (!o) return Promise.resolve();
    if (item.kind === 'level') {
      const levels = (o.levels ?? []).map((l, i): Level => (i === item.level ? { ...l, [item.field as 'tp' | 'sl']: price } : l));
      return paper.modify(a, o.id, { levels });
    }
    if (d.shift && !o.role) return paper.modify(a, o.id, shiftOrder(o, price - item.price, a.facts[item.symbol]?.tick ?? this.c.tick()));
    return paper.modify(a, o.id, { [item.field as 'limit' | 'stop']: price });
  }

  // --- Finding and drawing ----------------------------------------------------------

  private find(p: PointerInfo, label = false): Line | null {
    if (p.area !== 'pane' || p.pane !== MAIN) return null;
    const left = this.c.panes.rects()[0]?.left ?? 0;
    const middle = this.c.settings.get().trading.align === 'center';
    for (const l of this.lines) {
      if (l.y === null || l.item.key === 'new') continue;
      // The style sheet moves a label in the middle back by half its width.
      const x = p.paneX + left - l.el.offsetLeft + (middle ? l.el.offsetWidth / 2 : 0);
      if (x >= 0 && x <= l.el.offsetWidth && Math.abs(p.paneY - l.y) <= HEIGHT / 2) return l;
    }
    if (label) return null;
    let best = p.touch ? 14 : 5;
    let hit: Line | null = null;
    for (const l of this.lines) {
      const y = l.item.key === 'new' ? null : this.yOf(l.item, l.item.price);
      const d = y === null ? Infinity : Math.abs(y - p.paneY);
      if (d <= best) [best, hit] = [d, l];
    }
    return hit;
  }

  /** Texts that change with the price. */
  private values(): void {
    const a = this.account();
    if (!a) return;
    for (const l of this.lines) {
      const { item, price } = l;
      const o = item.order;
      const f = a.facts[item.symbol];
      const p = a.positions[item.symbol];
      const last = paper.price(a, item.symbol);
      // Beside a line on a chart in another currency stands what it really is at.
      const own = item.symbol === this.c.symbol ? '' : ` · ${ownText(a, item.symbol, price)}`;
      if (item.kind === 'position' && p) {
        setText(l.text, `${t(p.qty > 0 ? 'paper.long' : 'paper.short')} ${formatQty(p.qty)}${own}`);
        setText(l.value, last ? pnlText(a, f, p.qty, p.avg, last) : '');
        l.value.className = `paper-line-value ${f && last ? tone(pnl(f, p.qty, p.avg, last)) : ''}`;
        continue;
      }
      const exit = item.kind === 'level' ? (item.field as 'tp' | 'sl') : o?.role;
      if (exit) {
        const entry = item.kind === 'level' && o ? (orderPrice(o) ?? last ?? 0) : (p?.avg ?? 0);
        const size = item.kind === 'level' ? ((o ? o.qty : Math.abs(p?.qty ?? 0)) * (item.key === 'new' ? 100 : (o?.levels?.[item.level ?? 0]?.percent ?? 100))) / 100 : (o?.qty ?? 0);
        const from = item.key === 'new' && !o ? (p?.avg ?? 0) : entry;
        const signed = size * (item.kind === 'level' ? (this.side(item) === 'buy' ? 1 : -1) : Math.sign(p?.qty ?? 1));
        setText(l.text, `${o && item.kind === 'order' ? typeText(o) : t(`paper.${exit}Short`)} ${formatQty(size)}${own}`);
        setText(l.value, from ? pnlText(a, f, signed, from, price) : '');
        l.value.className = `paper-line-value ${f && from ? tone(pnl(f, signed, from, price)) : ''}`;
      } else if (o) {
        const limitPart = item.key.endsWith(':limit');
        setText(l.text, (limitPart ? t('paper.type.limit') : `${t(`paper.${o.side}`)} ${typeText(o).toLowerCase()} ${formatQty(o.qty)}${partnerOf(a, o) ? ' · OCO' : ''}`) + own);
        setText(l.value, this.drag?.moved && !own ? this.c.formatPrice(price) : '');
      }
    }
  }

  /** What lies over the chart where the labels are, as heights in the pane: the legend, and Sell and Buy. */
  private blocks(top: number): Array<[number, number]> {
    const boxes = this.lines.flatMap(({ el }) => (el.hidden ? [] : [el.getBoundingClientRect()]));
    const from = Math.min(...boxes.map((r) => r.left));
    const to = Math.max(...boxes.map((r) => r.right));
    const root = this.c.root.getBoundingClientRect().top + top;
    return Array.from(this.c.root.querySelectorAll('.legend-row, .legend-summary, .paper-quick-box'), (x) => x.getBoundingClientRect())
      .filter((r) => r.height > 0 && r.right > from && r.left < to)
      .map((r) => [r.top - root, r.bottom - root]);
  }

  /** Puts the labels on their lines, and apart where they would cover each other. */
  private place(): void {
    if (this.lines.length === 0) return;
    const pane = this.c.panes.rects()[0];
    if (!pane) return;
    const spread = options.flag('spread');
    const list = this.lines.map((l) => ({ l, y: this.yOf(l.item, l.price) })).sort((a, b) => (a.y ?? 0) - (b.y ?? 0));
    const free = labelPlaces(list.map((x) => x.y), pane.height, HEIGHT, spread ? 2 : null);
    const at = this.c.root.clientWidth <= NARROW ? clearOf(free, pane.height, HEIGHT, this.blocks(pane.top)) : free;
    list.forEach(({ l }, i) => {
      const y = at[i];
      l.y = y;
      l.el.hidden = y === null;
      if (y !== null) l.el.style.transform = `translateY(${Math.round(pane.top + y - HEIGHT / 2)}px)`;
    });
    this.layer.dataset.align = this.c.settings.get().trading.align;
    this.layer.style.setProperty('--plot-from', `${pane.left}px`);
    this.layer.style.setProperty('--plot', `${pane.left + pane.width}px`);
  }
}
