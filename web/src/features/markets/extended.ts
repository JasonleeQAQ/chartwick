import { t } from '../../core/i18n';
import './extended-messages';
import type { StockReply, StockRow } from './types';
import { whenText } from './when';

/** The last trade before the open or after the close, of stocks and funds. The server reads it only while somebody asks for one of these. */
export const EXTENDED = { extPrice: 'price', extChg: 'price', extPct: 'percent', extVolume: 'count' } as const;
export type ExtendedId = keyof typeof EXTENDED;
export const isExtended = (id: string): id is ExtendedId => id in EXTENDED;

/** They come in `ext` and are put beside the others. */
export const extendedOf = ({ ext }: StockRow): Partial<Record<ExtendedId, number>> => (ext ? { extPrice: ext.price, extChg: ext.chg, extPct: ext.pct, extVolume: ext.volume } : {});

/** '· before the open, 08:12', '' in the regular hours */
export function extendedText(r: Pick<StockReply, 'extended'>): string {
  const x = r.extended;
  return x?.session ? `· ${t(`mkt.ext.${x.session}`)}${x.asOf ? ` ${whenText(x.asOf)}` : ''}` : '';
}
/** Why these columns are empty */
export function extendedNotice(r: Pick<StockReply, 'extended'>): string {
  const x = r.extended;
  if (!x) return '';
  return x.session === '' ? t('mkt.ext.closed') : x.reading ? t('mkt.ext.reading') : '';
}
/** When the stock was traded last: one trade at five in the morning is no price of nine. */
export const extendedTip = (c: string, r: StockRow): string | undefined => (r.ext && isExtended(c) ? t('mkt.ext.trade', { time: whenText(r.ext.at), n: (r.ext.volume ?? 0).toLocaleString('en-US') }) : undefined);
