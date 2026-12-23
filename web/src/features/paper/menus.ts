import { charts } from '../../chart/host';
import { MAIN } from '../../chart/panes';
import { onMainScale } from '../../chart/target';
import { contextMenus, type ContextEntry, type MenuContext, type MenuSection } from '../../core/contextmenu';
import { drawingsOf } from '../../drawing/manager';
import { positionFacts, type PositionStyle } from '../../drawing/tools/position';
import { styleOf } from '../../drawing/registry';
import { shortSymbol } from '../../core/format';
import { t } from '../../core/i18n';
import { atVars, classOf, lastPrice, orderAt } from './actions';
import { subject, type FromPosition } from './commands';
import { accountName, fillText, orderText, pnlText, positionText, priceText, signedMoney } from './format';
import { ALIGN, type PaperLineData } from './items';
import { priced } from './market';
import { clean, QTY_STEP } from './math';
import { options, type PnlUnit } from './options';
import { paper } from './service';
import type { TableId } from './tables';
import type { Fill, Side } from './types';

type Column = { id: string; title: string; on: boolean };
/** The panel's code is loaded with the panel; it leaves its columns here. */
let columnsOf: ((t: TableId) => Column[]) | null = null;
export const setColumns = (fn: (t: TableId) => Column[]): void => void (columnsOf = fn);

/** The plan of a long or short position on the chart becomes an order. */
function fromDrawing(x: MenuContext): ContextEntry | null {
  const c = x.chart;
  const [d, ...more] = drawingsOf(c)?.many(x.ids ?? []) ?? [];
  if (!c || !d || more.length > 0 || (d.tool !== 'long' && d.tool !== 'short') || d.pane !== MAIN || !priced(c)) return null;
  const f = positionFacts(d);
  const step = QTY_STEP[classOf(c)];
  const units = f.quantity * styleOf<PositionStyle>(d).lot;
  const arg: FromPosition = { chart: c, side: f.target > f.entry ? 'long' : 'short', entry: f.entry, stop: f.stop, target: f.target, qty: Math.max(step, clean(Math.floor(units / step + 1e-9) * step)) };
  return { command: 'paper.fromPosition', arg, label: 'paper.fromPosition' };
}

/** Buy and sell at a price, each as the kind of order that would wait there. */
function atPrice(x: MenuContext): Array<ContextEntry | null | false> {
  const c = x.chart;
  if (!c || x.price === undefined || !onMainScale(x) || (x.pane && x.pane !== MAIN) || lastPrice(c) === undefined) return [];
  const { price } = x;
  const keys = options.flag('hotkeys');
  const one = (side: Side): ContextEntry | null => {
    const r = orderAt(c, side, price);
    return (
      r && {
        command: 'paper.at',
        arg: { chart: c, side, price },
        label: 'paper.at',
        vars: atVars(c, r),
        icon: side === 'buy' ? 'arrow-up' : 'arrow-down',
        hint: keys && r.type === 'limit' ? `Alt+Shift+${side === 'buy' ? 'B' : 'S'}` : undefined,
      }
    );
  };
  return [one('buy'), one('sell'), priced(c) && { command: 'paper.order', arg: { chart: c, price }, label: 'paper.ticketAt', vars: { price: c.formatPrice(price) } }];
}

const look = (x: MenuContext): ContextEntry => ({
  label: 'paper.menu',
  icon: 'trade',
  submenu: [
    { command: 'paper.buttons' },
    { command: 'paper.lines.orders', arg: { chart: x.chart } },
    { command: 'paper.lines.positions', arg: { chart: x.chart } },
    { command: 'paper.marks', arg: { chart: x.chart } },
    { command: 'paper.reverseButton', arg: { chart: x.chart } },
    { command: 'paper.spread' },
    { command: 'paper.hide' },
    alignMenu(x),
    unitMenu(),
    'separator',
    { command: 'paper.confirm' },
    { command: 'paper.hotkeys' },
    'separator',
    { command: 'panel.paper' },
  ],
});

const alignMenu = (x: MenuContext): ContextEntry => ({
  label: 'paper.align',
  submenu: ALIGN.map((align) => ({ command: 'paper.align', arg: { chart: x.chart, align }, label: `paper.align.${align}` })),
});

const unitMenu = (): ContextEntry => ({
  label: 'paper.unit',
  submenu: (['money', 'ticks', 'percent'] as PnlUnit[]).map((unit) => ({ command: 'paper.unit', arg: { unit }, label: `paper.unit.as${unit.charAt(0).toUpperCase()}${unit.slice(1)}` })),
});

const summary = (label: string): MenuSection => ({ id: 'summary', order: 0, items: [{ command: 'paper.summary', label, disabled: true }] });

function positionMenu(x: MenuContext): MenuSection[] {
  const s = subject({ chart: x.chart, data: x.data });
  if (!s?.position) return [];
  const { a, symbol, position: p } = s;
  const f = a.facts[symbol];
  const last = paper.price(a, symbol);
  const arg = { chart: x.chart, data: x.data };
  const has = a.orders.some((o) => o.symbol === symbol);
  return [
    summary(`${positionText(a, symbol)}${last ? `  ${pnlText(a, f, p.qty, p.avg, last)}` : ''}`),
    {
      id: 'position',
      order: 10,
      items: [
        { command: 'paper.protect', arg },
        { command: 'paper.reverse', arg },
        { label: 'paper.closePart', icon: 'part', submenu: [...[25, 50, 75].map((percent) => ({ command: 'paper.closePart', arg: { ...arg, percent }, label: 'paper.closePart.of', vars: { n: percent } })), { command: 'paper.closePart', arg }] },
        { command: 'paper.close', arg, danger: true },
      ],
    },
    {
      id: 'more',
      order: 30,
      items: [
        // Alerts watch live prices; a replay's average is of the past.
        a.kind === 'paper' && { command: 'alert.create', arg: { symbol, price: p.avg }, label: 'paper.alertAt', vars: { price: priceText(f, p.avg) } },
        { command: 'paper.order', arg: { symbol } },
        has && { command: 'paper.cancelSymbol', arg, vars: { symbol: shortSymbol(symbol) } },
        { command: 'paper.locate', arg: { data: { account: a.id, symbol } } },
      ],
    },
    { id: 'look', order: 60, items: [unitMenu(), alignMenu(x), { command: 'paper.spread' }, { command: 'paper.hide' }, { command: 'panel.paper' }] },
  ];
}

function orderMenu(x: MenuContext): MenuSection[] {
  const arg = { chart: x.chart, data: x.data };
  const s = subject(arg);
  if (!s?.order) return [];
  const { a, symbol, order: o } = s;
  const { level, field } = s.data;
  const exit = level !== undefined && (field === 'tp' || field === 'sl');
  const whole = { chart: x.chart, data: { ...(x.data as PaperLineData), level: undefined, field: undefined } };
  const price = exit ? o.levels?.[level]?.[field] : (o.limit ?? o.stop);
  return [
    summary(exit ? `${t(`paper.${field}`)} ${priceText(a.facts[symbol], price)} · ${orderText(a, o)}` : orderText(a, o)),
    {
      id: 'order',
      order: 10,
      items: [
        { command: 'paper.modify', arg: whole },
        !o.role && !o.levels?.length && { command: 'paper.modify', arg: whole, label: 'paper.addExits', icon: 'protect' },
        !exit && (o.type === 'stop' || o.type === 'trailing') && { command: 'paper.trailing', arg, label: o.type === 'trailing' ? 'paper.toFixed' : 'paper.toTrailing' },
        exit ? { command: 'paper.cancel', arg, label: 'common.remove', danger: true } : { command: 'paper.cancel', arg, danger: true },
      ],
    },
    {
      id: 'more',
      order: 30,
      items: [
        a.kind === 'paper' && price !== undefined && { command: 'alert.create', arg: { symbol, price }, label: 'paper.alertAt', vars: { price: priceText(a.facts[symbol], price) } },
        { command: 'paper.cancelSymbol', arg: whole, vars: { symbol: shortSymbol(symbol) } },
        { command: 'paper.cancelAll', arg: { data: { id: a.id } } },
        { command: 'paper.locate', arg: { data: { account: a.id, symbol } } },
      ],
    },
    { id: 'look', order: 60, items: [unitMenu(), alignMenu(x), { command: 'paper.spread' }, { command: 'paper.hide' }, { command: 'panel.paper' }] },
  ];
}

function executionMenu(x: MenuContext): MenuSection[] {
  const { fill, account } = x.data as { fill: Fill; account?: string };
  const a = paper.get(account ?? '') ?? null;
  const pnl = fill.closed && a ? `  ${signedMoney(fill.pnl, a.currency)}` : '';
  return [
    summary(`${fillText(a, fill)}${pnl}`),
    { id: 'fill', order: 10, items: [{ command: 'paper.fill.details', arg: { chart: x.chart, data: x.data } }, { command: 'price.copy', arg: { chart: x.chart, price: fill.price }, label: 'menu.copyPrice', vars: { price: priceText(a?.facts[fill.symbol], fill.price) } }] },
    { id: 'look', order: 60, items: [{ command: 'paper.marks', arg: { chart: x.chart } }, { command: 'paper.hide' }, { command: 'panel.paper' }] },
  ];
}

function accountMenu(x: MenuContext): MenuSection[] {
  const { id } = (x.data ?? {}) as { id?: string };
  const arg = { data: { id } };
  const a = id ? paper.get(id) : undefined;
  return [
    { id: 'accounts', order: 10, items: [...(a?.kind === 'replay' ? [] : paper.list().map((p): ContextEntry => ({ command: 'paper.account.select', arg: { id: p.id }, label: accountName(p), hint: signedMoney(paper.figures(p).equity, p.currency).replace('+', '') }))), { command: 'paper.account.new' }] },
    { id: 'account', order: 20, items: [{ command: 'paper.account.edit', arg }, { command: 'paper.account.reset', arg }, { command: 'paper.account.backups' }, { command: 'paper.account.delete', arg, danger: true }] },
    { id: 'options', order: 30, items: [{ command: 'paper.confirm' }, { command: 'paper.hotkeys' }, unitMenu(), { label: 'paper.notify', icon: 'info', submenu: [{ command: 'paper.toast' }, { command: 'paper.sound' }, { command: 'paper.system' }] }] },
    { id: 'all', order: 40, items: [{ command: 'paper.closeAll', arg, danger: true }, { command: 'paper.cancelAll', arg, danger: true }] },
  ];
}

export function registerPaperMenus(): () => void {
  const off = [
    contextMenus.register(['chart.empty', 'chart.series', 'chart.priceAxis', 'chart.plus'], (x) => [{ id: 'trade', order: 32, items: atPrice(x) }]),
    contextMenus.register(['chart.empty', 'chart.series'], (x) => [{ id: 'look', order: 60, items: [look(x)] }], { order: 5 }),
    contextMenus.register('positionLine', positionMenu),
    contextMenus.register('drawing', (x) => [{ id: 'trade', order: 36, items: [fromDrawing(x)] }]),
    contextMenus.register('orderLine', orderMenu),
    contextMenus.register('execution', executionMenu),
    contextMenus.register('paper.account', accountMenu),
    contextMenus.register('paper.row', (x) => {
      const { symbol = '' } = (x.data ?? {}) as { symbol?: string };
      return [{ id: 'row', order: 10, items: [{ command: 'paper.locate', arg: { data: x.data } }, { command: 'paper.order', arg: { chart: charts.active() ?? undefined, symbol } }, { command: 'paper.export' }] }];
    }),
    contextMenus.register('paper.header', (x) => {
      const { table } = x.data as { table: TableId };
      return [
        { id: 'columns', order: 10, items: (columnsOf?.(table) ?? []).map((c): ContextEntry => ({ command: 'paper.column', arg: { table, column: c.id, get on() { return columnsOf?.(table).find((x) => x.id === c.id)?.on; } }, label: c.title, keepOpen: true })) },
        { id: 'export', order: 20, items: [{ command: 'paper.export' }] },
      ];
    }),
  ];
  return () => off.forEach((f) => f());
}
