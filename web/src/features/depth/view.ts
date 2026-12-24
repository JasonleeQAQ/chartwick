import { commands } from '../../core/commands';
import { Disposer } from '../../core/events';
import { shortSymbol } from '../../core/format';
import { t } from '../../core/i18n';
import { perFrame } from '../../core/scheduler';
import type { PanelInstance } from '../../panels/registry';
import { quotes } from '../../net/market';
import { menuTarget } from '../../ui/contextmenu';
import { h, isTouch, setText, setTip, type Child } from '../../ui/dom';
import { icon } from '../../ui/icons';
import { openMenu } from '../../ui/menu';
import { toast } from '../../ui/toast';
import { classOf, lastPrice, quick } from '../paper/actions';
import { formatQty, orderText, pnlText, tone } from '../paper/format';
import { autoType, clean, QTY_STEP, roundTo } from '../paper/math';
import { options } from '../paper/options';
import { paper } from '../paper/service';
import type { PaperOrder, Side } from '../paper/types';
import { stepText, type DepthRow } from './commands';
import './depth.css';
import { middleOf, ordersByRow, priceOf, rowOf, sizeText } from './model';
import { depth } from './service';

const ROW = 20;
const WAY = 6;

interface Line {
  el: HTMLElement;
  buy: Cell;
  sell: Cell;
  price: HTMLElement;
  /** What it stands for now */
  n: number;
}
interface Cell {
  el: HTMLElement;
  bar: HTMLElement;
  size: HTMLElement;
  own: HTMLElement;
  key: string;
}

/** Prices in a column with what is asked for and offered at each, and the user's own paper orders among them. */
export function createDepthPanel(host: HTMLElement): PanelInstance {
  const off = new Disposer();
  let lines: Line[] = [];
  /** The row in the middle */
  let centre: number | null = null;
  /** The user has moved the rows, or the pointer is on them: what is about to be clicked must not run away. */
  let moved = false;
  let over = false;
  let step = 0;

  const btn = (command: string, name: string): HTMLElement => {
    const el = h('button', { type: 'button', class: 'icon-btn sm', data: { command }, on: { click: () => commands.run(command) } }, icon(name));
    setTip(el, t(command), commands.get(command)?.keys?.[0]);
    return el;
  };
  const title = h('span', { class: 'panel-title' });
  const stepName = h('span');
  const stepButton = h('button', { type: 'button', class: 'bar-btn', 'aria-haspopup': 'true', data: { open: 'step' }, tip: t('depth.step'), on: { click: () => openSteps() } }, stepName, icon('chevron-down'));
  const centreButton = btn('depth.centre', 'crosshair');
  const position = h('div', { class: 'depth-position' });
  const spread = h('span', { class: 'muted' });
  const qty = h('input', { type: 'number', min: '0', step: 'any', inputMode: 'decimal', class: 'field depth-qty', 'aria-label': t('paper.quantity') });
  const market = (side: Side): HTMLElement => h('button', { type: 'button', class: `depth-market ${side}`, data: { side }, tip: t('paper.badge'), on: { click: () => commands.run('depth.market', { side }) } }, t('depth.market', { side: t(`paper.${side}`) }));
  const rows = h('div', { class: 'depth-rows', tabIndex: 0, role: 'grid', 'aria-label': t('panel.depth') });
  const flat = h('button', { type: 'button', class: 'btn danger depth-flat', data: { command: 'depth.flat' }, tip: t('depth.flat'), on: { click: () => commands.run('depth.flat') } }, t('depth.flat.short'));
  const ladder = h(
    'div',
    { class: 'depth-ladder' },
    h('div', { class: 'depth-trade' }, market('sell'), qty, market('buy')),
    h('div', { class: 'depth-line heads' }, h('span', null, t('depth.bids')), h('span', null, t('depth.price')), h('span', null, t('depth.asks'))),
    rows,
    h('div', { class: 'depth-hint muted' }, t(isTouch() ? 'depth.hint.touch' : 'depth.hint')),
  );
  const why = h('div', { class: 'empty depth-why', hidden: true });
  const head = h('div', { class: 'depth-top' }, h('div', { class: 'panel-head' }, title, h('span', { class: 'spacer' }), stepButton, centreButton), h('div', { class: 'depth-info' }, position, h('span', { class: 'spacer' }), spread, flat));
  const panel = h('div', { class: 'depth', data: { keepClear: '' } }, head, ladder, why);
  host.append(panel);

  const openSteps = (): void =>
    void openMenu(
      stepButton,
      depth.steps.map((s) => ({ id: String(s), label: stepText(s), checked: s === depth.step, run: () => commands.run('depth.step', { step: s }) })),
    );

  const priceAt = (n: number): number => roundTo(clean(n * step, 12), depth.tick);

  // --- Orders -----------------------------------------------------------------------

  const order = (side: Side, n: number, stop: boolean): void => {
    const c = depth.trading;
    const last = c && lastPrice(c);
    if (!c || !last || n <= 0) return;
    const price = priceAt(n);
    if (stop && autoType(side, price, last) !== 'stop') return void toast({ title: t('paper.reason.stop_on_wrong_side'), kind: 'error' });
    const type = stop ? 'stop' : 'limit';
    void quick(c, { symbol: c.symbol, side, type, qty: options.qty(classOf(c)), [type]: price, tif: 'gtc' });
  };

  const chips = (cell: Cell, list: PaperOrder[] | undefined): void => {
    const a = paper.forChart(depth.chart);
    const key = (list ?? []).map((o) => `${o.id}:${o.qty}:${o.type}:${priceOf(o)}`).join();
    if (key === cell.key) return;
    cell.key = key;
    if (!list || !a) return cell.own.replaceChildren();
    const ids = list.map((o) => o.id);
    const total = list.reduce((s, o) => s + o.qty, 0);
    const text = `${list.every((o) => o.type === 'stop' || o.type === 'trailing') ? 'S ' : ''}${sizeText(total)}`;
    const cross = h('button', { type: 'button', 'aria-label': t('paper.cancel'), on: { click: () => commands.run('depth.cancelAt', { orders: ids }) } }, icon('x'));
    const chip = h('span', { class: `depth-own ${list[0].side}`, tip: t('depth.own', { list: list.map((o) => orderText(a, o, false)).join(' · ') }) }, h('b', null, text), cross);
    chip.addEventListener('click', (ev) => ev.stopPropagation());
    // One order has the menu it has on the chart; several have that of their price.
    if (list.length === 1) menuTarget(chip, () => ({ target: 'orderLine', chart: depth.chart ?? undefined, data: { account: a.id, symbol: list[0].symbol, order: list[0].id, kind: 'order' }, title: orderText(a, list[0]) }));
    cell.own.replaceChildren(chip);
  };

  // --- Rows -------------------------------------------------------------------------

  const makeCell = (side: Side, line: () => Line): Cell => {
    const [bar, size, own] = [h('i'), h('span', { class: 'depth-size' }), h('span', { class: 'depth-chips' })];
    const el = h('div', { class: `depth-cell ${side}`, role: 'gridcell', data: { side } }, bar, own, size);
    el.addEventListener('click', (ev) => order(side, line().n, ev.ctrlKey || ev.metaKey));
    return { el, bar, size, own, key: '' };
  };
  const makeLine = (): Line => {
    const line = { n: 0 } as Line;
    line.buy = makeCell('buy', () => line);
    line.sell = makeCell('sell', () => line);
    line.price = h('div', { class: 'depth-price', role: 'gridcell' });
    line.el = h('div', { class: 'depth-line', role: 'row' }, line.buy.el, line.price, line.sell.el);
    menuTarget(line.el, () => {
      if (line.n <= 0) return null;
      const all = own();
      const data: DepthRow = { price: priceAt(line.n), orders: [...(all.buy.get(line.n) ?? []), ...(all.sell.get(line.n) ?? [])].map((o) => o.id) };
      return { target: 'depth.row', chart: depth.chart ?? undefined, price: data.price, data, title: line.price.textContent ?? '' };
    });
    return line;
  };
  const own = (): Record<Side, Map<number, PaperOrder[]>> => ordersByRow(paper.forChart(depth.chart)?.orders ?? [], depth.symbol, step);

  const fit = (): void => {
    const count = Math.max(0, Math.floor(rows.clientHeight / ROW));
    if (count === lines.length) return;
    while (lines.length < count) lines.push(makeLine());
    lines = lines.slice(0, count);
    rows.replaceChildren(...lines.map((l) => l.el));
    draw();
  };

  const follow = (): void => {
    const now = middleOf(depth.book, depth.last, step);
    if (now === null) return;
    // Not with every tick: rows that stand still can be read.
    const far = centre === null || Math.abs(now - centre) > lines.length / 4;
    if (centre === null || (far && depth.auto && !moved && !over)) centre = now;
  };

  const cellOf = (cell: Cell, q: number | undefined, most: number, known: boolean): void => {
    setText(cell.size, q ? sizeText(q) : known ? '' : '·');
    cell.bar.style.width = q ? `${Math.max(1, (q / most) * 100).toFixed(1)}%` : '0';
    cell.el.classList.toggle('unknown', !known);
  };

  const drawRows = (): void => {
    const { book, chart } = depth;
    if (!book || !chart) return;
    if (step !== book.step) {
      // Rows of another height: the price stays in sight, or else what was in the middle.
      const now = middleOf(book, depth.last, step);
      if (centre !== null && now !== null && step > 0 && Math.abs(now - centre) > lines.length / 2) centre = Math.round((centre * step) / book.step);
      else centre = null;
      step = book.step;
      rows.dataset.step = String(step);
    }
    follow();
    if (centre === null) return;
    const top = centre + Math.floor(lines.length / 2);
    const mine = own();
    const last = depth.last;
    const at = last === undefined ? null : book.bid && last <= book.bid ? Math.floor(last / step + 1e-6) : book.ask && last >= book.ask ? Math.ceil(last / step - 1e-6) : rowOf(last, step);
    const held = paper.forChart(chart)?.positions[depth.symbol];
    let most = 0;
    for (const i of lines.keys()) most = Math.max(most, book.bids.get(top - i) ?? 0, book.asks.get(top - i) ?? 0);
    lines.forEach((l, i) => {
      l.n = top - i;
      const real = l.n > 0;
      l.el.dataset.row = String(l.n);
      setText(l.price, real ? chart.formatPrice(priceAt(l.n)) : '');
      l.price.classList.toggle('last', l.n === at);
      l.price.classList.toggle('held', held !== undefined && rowOf(held.avg, step) === l.n);
      const known = l.n >= book.low && l.n <= book.high;
      cellOf(l.buy, book.bids.get(l.n), most, known);
      cellOf(l.sell, book.asks.get(l.n), most, known);
      l.el.title = known || !real ? '' : t('depth.unknown');
      chips(l.buy, mine.buy.get(l.n));
      chips(l.sell, mine.sell.get(l.n));
    });
    const now = middleOf(book, last, step);
    centreButton.classList.toggle('active', now !== null && Math.abs(now - centre) > lines.length / 2);
  };

  // --- Head -------------------------------------------------------------------------

  const drawHead = (): void => {
    const { chart: c, book } = depth;
    setText(title, [shortSymbol(depth.symbol), depth.exchange].filter(Boolean).join(' · ') || t('panel.depth'));
    setText(stepName, stepText(depth.step));
    setText(spread, book?.bid && book.ask && c ? t('depth.spread', { n: c.formatPrice(Math.max(0, clean(book.ask - book.bid))) }) : '');
    const a = paper.forChart(c);
    const p = a?.positions[depth.symbol];
    const parts: Child[] = [];
    if (a && p) {
      const last = c ? lastPrice(c) : undefined;
      const f = a.facts[p.symbol];
      parts.push(h('b', { class: p.qty > 0 ? 'paper-buy' : 'paper-sell' }, `${t(p.qty > 0 ? 'paper.long' : 'paper.short')} ${formatQty(p.qty)}`));
      if (last) parts.push(h('span', { class: tone(paper.unrealized(a, p)) }, pnlText(a, f, p.qty, p.avg, last)));
    } else parts.push(h('span', { class: 'muted' }, t('depth.flatNow')));
    position.replaceChildren(...(parts as Node[]));
    flat.disabled = !commands.enabled('depth.flat');
    if (document.activeElement !== qty) {
      qty.value = String(options.qty(classOf(c)));
      qty.step = String(QTY_STEP[classOf(c)]);
    }
  };

  const reason = (): string => {
    const { missing, kind } = depth;
    const own = `depth.missing.${kind}`;
    return missing === 'none' && t(own) !== own ? t(own) : t(`depth.missing.${missing ?? 'wait'}`);
  };

  const draw = perFrame(() => {
    drawHead();
    const { missing } = depth;
    ladder.hidden = stepButton.hidden = centreButton.hidden = missing !== null;
    why.hidden = missing === null;
    panel.dataset.state = missing ?? 'book';
    if (missing) {
      const text = h('p', null, reason());
      if (why.textContent !== text.textContent) why.replaceChildren(text);
      return;
    }
    drawRows();
  });

  // --- Moving -----------------------------------------------------------------------

  const move = (by: number): void => {
    if (centre === null || !by) return;
    centre += by;
    moved = true;
    draw();
  };
  let rest = 0;
  rows.addEventListener(
    'wheel',
    (ev) => {
      if (ev.ctrlKey) return;
      ev.preventDefault();
      rest += (ev.deltaMode === 1 ? ev.deltaY * ROW : ev.deltaY) / 33;
      const by = Math.trunc(rest);
      rest -= by;
      move(-by);
    },
    { passive: false },
  );
  rows.addEventListener('keydown', (ev) => {
    const by = { ArrowUp: 1, ArrowDown: -1, PageUp: lines.length - 1, PageDown: 1 - lines.length }[ev.key];
    if (!by || ev.ctrlKey || ev.altKey || ev.shiftKey) return;
    ev.preventDefault();
    ev.stopPropagation();
    move(by);
  });
  rows.addEventListener('pointerenter', (ev) => void (over = ev.pointerType === 'mouse'));
  rows.addEventListener('pointerleave', () => void (over = false));
  let finger: { id: number; y: number; from: number; far: boolean } | null = null;
  rows.addEventListener('pointerdown', (ev) => {
    finger = ev.pointerType !== 'mouse' && centre !== null ? { id: ev.pointerId, y: ev.clientY, from: centre, far: false } : null;
  });
  rows.addEventListener('pointermove', (ev) => {
    if (!finger || ev.pointerId !== finger.id || centre === null) return;
    const dy = ev.clientY - finger.y;
    finger.far ||= Math.abs(dy) > WAY;
    if (finger.far) move(finger.from + Math.round(dy / ROW) - centre);
  });
  // After a drag the click that some browsers send still is none.
  rows.addEventListener('click', (ev) => finger?.far && ev.stopPropagation(), true);

  qty.addEventListener('change', () => {
    if (qty.valueAsNumber > 0) options.setQty(classOf(depth.chart), qty.valueAsNumber);
    else qty.value = String(options.qty(classOf(depth.chart)));
  });

  const size = new ResizeObserver(fit);
  size.observe(rows);
  menuTarget(head, () => ({ target: 'depth.head', chart: depth.chart ?? undefined, title: title.textContent ?? '' }));
  menuTarget(panel, () => ({ target: 'depth.head', chart: depth.chart ?? undefined, title: title.textContent ?? '' }));

  let stop: (() => void) | null = null;
  let live: (() => void) | null = null;
  let watched = '';
  const watch = (): void => {
    const symbol = stop && depth.symbol && !depth.chart?.replay ? depth.symbol : '';
    if (symbol === watched) return;
    watched = symbol;
    live?.();
    live = symbol ? quotes.subscribe([symbol], () => draw()) : null;
  };
  const shown = (on: boolean): void => {
    if (on === (stop !== null)) return;
    if (on) stop = depth.start();
    else {
      stop?.();
      stop = null;
    }
    watch();
    draw();
  };
  off.add(
    depth.events.on('book', draw),
    depth.events.on('look', () => {
      watch();
      draw();
    }),
    depth.events.on('centre', () => {
      moved = false;
      centre = null;
      draw();
    }),
    paper.events.on('changed', draw),
    paper.events.on('prices', draw),
    ...(['stock', 'future', 'index', 'fx', 'crypto'] as const).map((k) => options.onQty(k, draw)),
    () => size.disconnect(),
    () => shown(false),
    () => draw.cancel(),
    () => panel.remove(),
  );
  shown(true);
  return { shown, destroy: () => off.dispose() };
}
