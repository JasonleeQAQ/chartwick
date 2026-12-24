import { contextMenus, type ContextEntry, type MenuContext, type MenuSection } from '../../core/contextmenu';
import { shortSymbol } from '../../core/format';
import { addToMenu } from '../../panels/watchlist/menus';
import type { PfArg } from './actions';
import { desk } from './current';
import { COLS, GROUPS, PLOTS, SHAPES } from './desk';
import { portfolios } from './store';
import { SPANS } from './types';

const cmd = (command: string, arg?: unknown, look: Partial<ContextEntry> = {}): ContextEntry => ({ command, arg, ...look }) as ContextEntry;
const of = (x: MenuContext): PfArg => (x.data ?? {}) as PfArg;
const choice = (name: string, command: string, all: readonly string[]): ContextEntry => ({ label: `pf.${name}`, submenu: all.map((v) => ({ command, arg: v, label: `pf.${name}.${v}`, variant: true })) });

function item(x: MenuContext): MenuSection[] {
  const a = { portfolio: of(x).portfolio };
  const others = portfolios.list().length > 1;
  return [
    { id: 'open', order: 10, items: [desk()?.id !== a.portfolio && cmd('portfolio.open', a), cmd('portfolio.tx.add', a), cmd('portfolio.edit', a)] },
    { id: 'place', order: 40, items: [cmd('portfolio.watchlist', a), cmd('portfolio.marks', undefined, { toggle: true })] },
    { id: 'edit', order: 50, items: [cmd('portfolio.duplicate', a), cmd('portfolio.new'), cmd('portfolio.offers.back', a)] },
    { id: 'file', order: 80, items: [cmd('portfolio.import', a), cmd('portfolio.export', a), others && cmd('portfolio.exportAll'), cmd('portfolio.xlsx', a), cmd('portfolio.fromPaper', a, { label: 'pf.paper.add' })] },
    { id: 'remove', order: 90, items: [cmd('portfolio.deleted'), cmd('portfolio.remove', a, { danger: true })] },
  ];
}

const symbolItems = (symbol: string): ContextEntry[] => [cmd('markets.chart', { symbol }), cmd('symbol.openTab', { symbol }), cmd('symbol.info', { symbol })];

const tableItems = (): ContextEntry[] => [choice('cols', 'portfolio.cols', COLS), choice('by', 'portfolio.by', GROUPS), cmd('portfolio.closed', undefined, { toggle: true })];

/** The table of the holdings: its head, the line of a group, and what all come to */
function holdings(x: MenuContext): MenuSection[] {
  const { portfolio, symbols = [], text } = of(x);
  return [
    { id: 'look', order: 20, items: tableItems() },
    { id: 'edit', order: 30, items: [cmd('portfolio.tx.add', { portfolio })] },
    { id: 'place', order: 40, items: [symbols.length > 0 && addToMenu(symbols)] },
    { id: 'copy', order: 75, items: [text !== undefined && cmd('portfolio.copyText', { text }), cmd('portfolio.table.copy')] },
    { id: 'file', order: 80, items: [cmd('portfolio.table.csv')] },
  ];
}

function holding(x: MenuContext): MenuSection[] {
  const { portfolio, symbol = '', short = false, text } = of(x);
  const add = (type: string): ContextEntry => cmd('portfolio.tx.add', { portfolio, symbol, type }, { label: `pf.add.${type}`, variant: true, icon: '' });
  return [
    { id: 'open', order: 10, items: symbolItems(symbol) },
    { id: 'trade', order: 30, items: [{ label: 'pf.enter', icon: 'plus', submenu: (short ? ['short', 'cover', 'dividend', 'split', 'fee'] : ['buy', 'sell', 'dividend', 'split', 'fee']).map(add) }, cmd('portfolio.holding.set', { portfolio, symbol, short }), cmd('portfolio.holding.txs', { portfolio, symbol }), cmd('alert.create', { symbol })] },
    { id: 'place', order: 40, items: [addToMenu([symbol])] },
    { id: 'look', order: 60, items: tableItems() },
    { id: 'copy', order: 75, items: [text !== undefined && cmd('portfolio.copyText', { text }), cmd('portfolio.table.copy')] },
    { id: 'file', order: 80, items: [cmd('portfolio.table.csv')] },
    { id: 'remove', order: 90, items: [cmd('portfolio.holding.remove', { portfolio, symbol }, { danger: true, label: 'pf.holding.remove', vars: { symbol: shortSymbol(symbol) } })] },
  ];
}

function tx(x: MenuContext): MenuSection[] {
  const { portfolio, tx: id, text } = of(x);
  const a = { portfolio, tx: id };
  const t = portfolios.get(portfolio ?? '')?.txs.find((y) => y.id === id);
  const onChart = x.target === 'portfolio.mark';
  return [
    { id: 'open', order: 10, items: [cmd('portfolio.tx.edit', a), onChart ? cmd('portfolio.open', a) : cmd('portfolio.tx.chart', a), !onChart && t?.symbol !== undefined && cmd('symbol.info', { symbol: t.symbol })] },
    { id: 'edit', order: 50, items: [cmd('portfolio.tx.duplicate', a), !onChart && t?.symbol !== undefined && cmd('portfolio.holding.txs', { portfolio, symbol: t.symbol }), !onChart && cmd('portfolio.tx.add', { portfolio })] },
    { id: 'look', order: 60, items: [onChart && cmd('portfolio.marks', undefined, { toggle: true })] },
    { id: 'copy', order: 75, items: [text !== undefined && cmd('portfolio.copyText', { text })] },
    { id: 'file', order: 80, items: [!onChart && cmd('portfolio.export', { portfolio })] },
    { id: 'remove', order: 90, items: [cmd('portfolio.tx.remove', a, { danger: true })] },
  ];
}

const chart = (x: MenuContext): MenuSection[] => [
  { id: 'look', order: 20, items: [choice('plot', 'portfolio.plot', PLOTS), choice('span', 'portfolio.span', SPANS)] },
  { id: 'edit', order: 50, items: [cmd('portfolio.edit', undefined, { label: 'pf.benchmark.change' })] },
  { id: 'copy', order: 75, items: [of(x).text !== undefined && cmd('portfolio.copyText', { text: of(x).text }), cmd('portfolio.table.copy')] },
  { id: 'file', order: 80, items: [cmd('portfolio.table.csv'), cmd('portfolio.image'), cmd('markets.refresh')] },
];

function share(x: MenuContext): MenuSection[] {
  const { symbols = [], text } = of(x);
  return [
    { id: 'open', order: 10, items: symbols.length === 1 ? symbolItems(symbols[0]) : [] },
    { id: 'look', order: 20, items: [choice('group', 'portfolio.group', GROUPS), choice('shape', 'portfolio.shape', SHAPES)] },
    { id: 'place', order: 40, items: [symbols.length > 0 && addToMenu(symbols)] },
    { id: 'copy', order: 75, items: [text !== undefined && cmd('portfolio.copyText', { text }), cmd('portfolio.table.copy')] },
    { id: 'file', order: 80, items: [cmd('portfolio.table.csv')] },
  ];
}

function offer(x: MenuContext): MenuSection[] {
  const a = of(x);
  return [
    { id: 'open', order: 10, items: [cmd('portfolio.offer.take', a, { disabled: !(x.data as { ready?: boolean }).ready }), cmd('portfolio.offer.skip', a)] },
    { id: 'more', order: 20, items: a.offer ? [cmd('symbol.info', { symbol: a.offer.symbol }), cmd('portfolio.copyText', { text: x.title })] : [] },
  ];
}

export function registerMenus(): () => void {
  const off = [
    contextMenus.register('portfolio.item', item),
    contextMenus.register('markets.page', (x) => (of(x) as { tab?: string }).tab !== 'portfolio' || portfolios.list().length > 0 ? [] : [{ id: 'open', order: 10, items: [cmd('portfolio.new'), cmd('portfolio.import'), cmd('portfolio.fromPaper')] }]),
    contextMenus.register('portfolio.holding', holding),
    contextMenus.register('portfolio.holdings', holdings),
    contextMenus.register(['portfolio.tx', 'portfolio.mark'], tx),
    contextMenus.register('portfolio.chart', chart),
    contextMenus.register('portfolio.share', share),
    contextMenus.register('portfolio.offer', offer),
  ];
  return () => off.forEach((f) => f());
}
