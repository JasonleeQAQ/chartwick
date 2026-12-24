import { t } from '../../core/i18n';
import { quotes } from '../../net/market';
import { epsHint, peHint } from '../../panels/details/ratio';
import { facts } from '../../panels/watchlist/facts';
import { feed, type Want } from './feed';
import { applies, type Cell, type Col, type Known1 } from './model';
import { cellText } from './text';

/** Everything known of a symbol, without asking. */
export function lookUp(symbol: string): Known1 {
  const info = facts.get(symbol);
  const get = <K extends Want>(kind: K, arg = '') => (kind === 'coin' && info === undefined ? undefined : applies(kind, symbol, info) ? feed.get(kind, symbol, arg) : null);
  return { symbol, info, quote: quotes.get(symbol), stats: get('stats'), rating: get('rating', '1D'), market: get('market'), coin: get('coin'), events: get('events'), financials: get('financials') };
}

/** How a figure is written: its words, its colour, and what is said about it */
export function dress(cell: Cell, col: Col, x: Partial<Known1> = {}): { text: string; tone: string; tip: string } {
  const { v, old } = cell;
  const sign = (n: number, least: number): string => (n > least ? 'up' : n < -least ? 'down' : '');
  const tone = v === null || v === undefined || old || (col.id === 'pe' && x.market?.peFrom) ? 'muted' : typeof v !== 'number' ? '' : col.unit === 'grade' ? sign(v, 0.1) : col.signed ? sign(v, 0) : '';
  const tip = old ? t('det.old', { date: old }) : col.id === 'pe' && x.market ? peHint(x.market) : col.id === 'eps' && x.market?.eps ? epsHint(x.market) : col.id === 'volume' && x.info?.hasVolume === false ? t('watch.vol.none') : '';
  return { text: cellText(cell, col.unit, { id: col.id, decimals: x.info?.decimals, signed: col.signed }), tone, tip };
}
