import { charts } from '../../chart/host';
import { MAIN } from '../../chart/panes';
import { onMainScale } from '../../chart/target';
import { ownMenu } from '../../panels/own-menu';
import { commands } from '../../core/commands';
import { contextMenus, type ContextEntry, type MenuContext, type MenuSection } from '../../core/contextmenu';
import { drawingsOf } from '../../drawing/manager';
import { positionFacts, type PositionStyle } from '../../drawing/tools/position';
import { styleOf } from '../../drawing/registry';
import { shortSymbol } from '../../core/format';
import { t } from '../../core/i18n';
import { atVars, classOf, lastPrice, orderAt, pairAt } from './actions';
import { subject, type FromPosition } from './commands';
import { accountName, fillText, formatQty, orderText, pnlText, positionText, priceText, signedMoney } from './format';
import { ALIGN, type PaperLineData } from './items';
import { priced } from './market';
import { clean, pairable, partnerOf, partOf, QTY_STEP, type PairKind } from './math';
import { options, type PnlUnit } from './options';
import { paper } from './service';
import type { TableId } from './tables';
import type { AssetClass, Fill, Side } from './types';

type Column = { id: string; title: string; on: boolean };
/** The panel's code is loaded with the panel; it leaves its columns here. */
let columnsOf: ((t: TableId) => Column[]) | null = null;
export const setColumns = (fn: (t: TableId) => Column[]): void => void (columnsOf = fn);

/** The plan of a long or short position on the chart becomes an order. */
function fromDrawing(x: MenuContext): ContextEntry | null {
  const c = x.chart;
  const [d, ...more] = drawingsOf(c)?.many(x.ids ?? []) ?? [];
  if (!c || !d || more.length > 0 || (d.tool !== 'long' && d.tool !== 'short') || d.pane !== MAIN || !priced(c)) return null;
  const f = positionFacts(d, undefined, c.info?.point);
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
  return [one('buy'), one('sell'), priced(c) && { command: 'paper.order', arg: { chart: c, price }, label: 'paper.ticketAt', vars: { price: c.formatPrice(price) } }, pairs(c, price)];
}

/** Two orders around the last price, as far from it as the pointer is: one cancels the other. */
function pairs(c: NonNullable<MenuContext['chart']>, price: number): ContextEntry | null {
  const kinds = (['breakout', 'range'] as PairKind[]).flatMap((kind): ContextEntry[] => {
    const r = priced(c) ? pairAt(c, kind, price) : null;
    const f = r && paper.forChart(c)?.facts[r.symbol];
    const at = (o: { limit?: number; stop?: number } | undefined): string => priceText(f || undefined, o?.limit ?? o?.stop ?? 0);
    return r ? [{ command: 'paper.pair', arg: { chart: c, kind, price }, label: `paper.oco.${kind}`, vars: { buy: at(r), sell: at(r.oco) } }] : [];
  });
  return kinds.length ? { label: 'paper.oco.menu', icon: 'link', submenu: [...kinds, { command: 'paper.order', arg: { chart: c, price, pair: true }, label: 'paper.oco.ticket' }] } : null;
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

/** Amounts that are close at hand between Sell and Buy */
const AMOUNTS: Record<AssetClass, readonly number[]> = { stock: [1, 5, 10, 25, 50, 100, 200, 500, 1000], future: [1, 2, 3, 5, 10, 20], index: [1, 2, 5, 10, 20, 50], fx: [1000, 5000, 10_000, 25_000, 50_000, 100_000], crypto: [0.001, 0.01, 0.05, 0.1, 0.25, 0.5, 1, 5, 10] };

/** Sell, Buy and the quantity between them */
function quickMenu(x: MenuContext): MenuSection[] {
  const c = x.chart;
  if (!c) return [];
  const { side } = x.data as { side?: Side };
  const cls = classOf(c);
  const a = { chart: c };
  const amounts: ContextEntry[] = (AMOUNTS[cls] ?? AMOUNTS.stock).map((n) => ({ command: 'paper.qty', arg: { ...a, qty: n }, label: n.toLocaleString('en-US') }));
  return [
    { id: 'order', order: 10, items: [{ command: 'paper.order', arg: side ? { ...a, side } : a }, commands.enabled('paper.close', a) && { command: 'paper.close', arg: a, danger: true }] },
    { id: 'qty', order: 20, items: side ? [{ label: 'paper.quantity', submenu: amounts }] : [{ header: 'paper.quantity' }, ...amounts] },
    { id: 'look', order: 60, items: [look(x), { command: 'paper.confirm' }, { command: 'paper.hotkeys' }] },
    { id: 'settings', order: 100, items: [{ command: 'paper.buttons', label: 'paper.buttons.hide', icon: 'eye-off', checked: undefined }, { command: 'chart.settings', arg: { ...a, tab: 'trading' }, label: 'menu.settings' }] },
  ];
}

const summary = (label: string): MenuSection => ({ id: 'summary', order: 0, items: [{ command: 'paper.summary', label, disabled: true }] });

function positionMenu(x: MenuContext): MenuSection[] {
  const s = subject({ chart: x.chart, data: x.data });
  if (!s?.position) return [];
  const { a, symbol, position: p } = s;
  const f = a.facts[symbol];
  const last = paper.price(a, symbol);
  const arg = { chart: x.chart, data: x.data };
  const has = a.orders.some((o) => o.symbol === symbol);
  // Of one share there is no quarter, and of three a quarter is none.
  const parts = [25, 50, 75].map((percent) => [percent, partOf(Math.abs(p.qty), percent, f?.class)] as const).filter(([, qty]) => qty > 0);
  return [
    summary(`${positionText(a, symbol)}${last ? `  ${pnlText(a, f, p.qty, p.avg, last)}` : ''}`),
    {
      id: 'position',
      order: 10,
      items: [
        { command: 'paper.protect', arg },
        { command: 'paper.reverse', arg },
        { label: 'paper.closePart', icon: 'part', submenu: [...parts.map(([percent, qty]) => ({ command: 'paper.closePart', arg: { ...arg, percent }, label: 'paper.closePart.of', vars: { n: percent }, hint: formatQty(qty) })), { command: 'paper.closePart', arg }] },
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
  const other = exit ? undefined : partnerOf(a, o);
  const free = exit ? [] : pairable(a, o);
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
        free.length > 0 && { label: 'paper.oco.link', icon: 'link', submenu: free.map((x) => ({ command: 'paper.link', arg: { ...whole, other: x.id }, label: orderText(a, x, false) })) },
        other && { command: 'paper.unlink', arg: whole, vars: { order: orderText(a, other, false) } },
        exit ? { command: 'paper.cancel', arg, label: 'common.remove', danger: true } : { command: 'paper.cancel', arg, danger: true },
        other && { command: 'paper.cancelPair', arg: whole, danger: true },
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
    contextMenus.register('paper.table', (x) => {
      const arg = { data: { id: (x.data as { id: string }).id } };
      const { chart } = x;
      return [
        { id: 'order', order: 10, items: [{ command: 'paper.order', arg: { chart } }, ...(['paper.closeAll', 'paper.cancelAll'] as const).map((command) => commands.enabled(command, arg) && { command, arg, danger: true })] },
        { id: 'account', order: 20, items: [{ label: 'paper.accounts', icon: 'trade', submenu: accountMenu({ ...x, data: arg.data }).filter((s) => s.id === 'accounts' || s.id === 'account').flatMap((s) => ['separator' as const, ...s.items.filter((i) => i !== null && i !== false && i !== undefined)]) }] },
        { id: 'look', order: 60, items: [look(x), unitMenu(), { command: 'paper.export' }] },
      ];
    }),
    ownMenu('paper', 'paper.table', () => ({ id: paper.shown()?.id })),
    contextMenus.register('paper.quick', quickMenu),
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
