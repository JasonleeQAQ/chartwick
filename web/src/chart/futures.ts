import type { ContextEntry, MenuContext } from '../core/contextmenu';
import { shortSymbol } from '../core/format';
import type { Session, SymbolInfo } from '../net/types';

/** Extended hours of a stock are the electronic session of a future: all of it, the regular hours too. */
export const sessionLabel = (info: SymbolInfo | null | undefined, s: Session): string => `cmd.session.${s}${info?.kind === 'future' ? '.future' : ''}`;

/** Front month or the one after it, where the source has both. */
export function monthsMenu(x: MenuContext): ContextEntry | null {
  const list = x.chart?.info?.months ?? [];
  if (list.length < 2) return null;
  return {
    label: 'cmd.month',
    icon: 'calendar',
    submenu: list.map((symbol, i) => ({ command: 'chart.month', arg: { chart: x.chart, symbol }, label: i === 0 ? 'cmd.month.front' : 'cmd.month.next', hint: shortSymbol(symbol) })),
  };
}
