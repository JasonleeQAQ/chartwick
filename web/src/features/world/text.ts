import { formatPct, formatPrice, formatSigned, guessDecimals, shortSymbol } from '../../core/format';
import { t } from '../../core/i18n';
import { quotes } from '../../net/market';
import '../../panels/details/messages';
import { facts } from '../../panels/watchlist/facts';
import { toTabs } from '../paper/csv';
import { feed } from '../watchtable/feed';
import './messages';
import { COLS, valuesOf, type ColId, type Values } from './model';

export const nameOf = (symbol: string): string => t(`world.${symbol}`);
/** The codes of Chinese exchanges are digits: with the exchange one knows whose. */
export const codeOf = (symbol: string): string => (/:\d+$/.test(symbol) ? symbol : shortSymbol(symbol));
export const valuesNow = (symbol: string): Values => valuesOf(quotes.get(symbol), feed.get('stats', symbol));

export function cellText(symbol: string, col: ColId, v: number | undefined): string {
  // Not read yet is not the same as that there is none.
  if (v === undefined) return feed.get('stats', symbol) === undefined ? '…' : '—';
  // Another market's decimals are not known until the server has told them.
  const decimals = facts.get(symbol)?.decimals ?? guessDecimals(valuesNow(symbol).last ?? v);
  if (col === 'last') return formatPrice(v, decimals);
  return col === 'chg' ? formatSigned(v, decimals) : formatPct(v / 100);
}
export const toneOf = (col: ColId, v: number | undefined): string => (col === 'last' || !v ? '' : v > 0 ? 'up' : 'down');
/** How late the prices are, where that is known */
export function lateText(symbol: string): string {
  const delay = facts.get(symbol)?.delay;
  return typeof delay === 'number' && delay > 0 ? t('world.late', { n: delay }) : '';
}
/** A row as text, for the clipboard */
export function rowText(symbol: string): string {
  const v = valuesNow(symbol);
  return toTabs([codeOf(symbol), nameOf(symbol), ...COLS.map((c) => cellText(symbol, c, v[c]))]);
}
