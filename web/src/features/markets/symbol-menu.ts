import type { ContextEntry, MenuSection } from '../../core/contextmenu';
import { shortSymbol } from '../../core/format';
import { workspace } from '../../layout/workspace';
import { addToMenu, flagMenu } from '../../panels/watchlist/menus';

const cmd = (command: string, arg?: unknown, look: object = {}): ContextEntry => ({ command, arg, ...look });

/** What every row of a list beside the chart has */
export function symbolSections(symbol: string, price?: number): MenuSection[] {
  const a = { symbol };
  const places = workspace.places();
  return [
    { id: 'flag', order: 5, items: [cmd('watchlist.flag', a), flagMenu([symbol])] },
    {
      id: 'open',
      order: 10,
      items: [
        cmd('watchlist.open', a),
        places.length > 1 && { label: 'layout.openIn', icon: 'layout', submenu: places.map((p, to) => cmd('layout.openIn', { symbol, to }, { label: 'layout.place', vars: { n: to + 1, symbol: shortSymbol(p.symbol), tf: p.tf } })) },
        cmd('layout.openInNewCell', a),
        cmd('symbol.openTab', a),
        cmd('symbol.info', a),
      ],
    },
    { id: 'alert', order: 30, items: [cmd('alert.create', { symbol, price }, { label: 'alert.new.on', vars: { symbol: shortSymbol(symbol) } }), cmd('watchlist.compare', a)] },
    { id: 'place', order: 40, items: [addToMenu([symbol])] },
    { id: 'edit', order: 50, items: [cmd('note.edit', a), cmd('symbol.copy', a)] },
  ];
}
/** Several rows together */
export const symbolsSections = (symbols: string[]): MenuSection[] => [
  { id: 'flag', order: 5, items: [cmd('watchlist.flag', { symbols }), flagMenu(symbols)] },
  { id: 'alert', order: 30, items: [cmd('watchlist.compare', { symbols })] },
  { id: 'place', order: 40, items: [addToMenu(symbols)] },
];
