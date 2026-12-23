import { formatVolume } from '../../core/format';
import { t } from '../../core/i18n';
import { h } from '../../ui/dom';
import type { Coin } from './api';
import { line, percent, type Block, type Ctx } from './block';

const DOLLARS = ['USD', 'USDT', 'USDC'];

/** Small coins share a code with large ones: false when this one is worth something else. */
export function isCoin(c: Ctx, x: Pick<Coin, 'price'> | null | undefined): boolean {
  const last = c.quote()?.last;
  return !(last && x?.price && DOLLARS.includes(c.info?.currency ?? '') && Math.abs(last / x.price - 1) > 0.25);
}

export const coinBlock: Block = {
  id: 'coin',
  draw(c) {
    if (c.info?.kind !== 'crypto') return null;
    const got = c.get('coin');
    if (got === undefined) return 'wait';
    if (got === null) return 'failed';
    const x = got.data;
    if (!x) return null;
    if (!isCoin(c, x)) return null;
    const money = (label: string, v: number | null): HTMLElement | null => (v === null ? null : line(c, { label: t(label), value: `${formatVolume(v)} USD` }));
    const count = (label: string, v: number | null): HTMLElement | null => (v === null ? null : line(c, { label: t(label), value: `${formatVolume(v)} ${x.code}` }));
    const extreme = (label: string, v: number | null, date = ''): HTMLElement | null => {
      if (v === null) return null;
      const away = x.price ? ` (${percent(100 * (x.price / v - 1), 0)})` : '';
      return line(c, { label: t(label), value: `${c.price(v)}${away}`, price: v, ...(date ? { date } : {}) }, date);
    };
    return {
      body: h(
        'div',
        { class: 'dt-lines' },
        x.rank ? line(c, { label: t('det.coin.rank'), value: `#${x.rank}` }) : null,
        money('det.cap', x.cap),
        money('det.coin.diluted', x.diluted),
        money('det.coin.volume', x.volume),
        count('det.coin.supply', x.supply),
        count('det.coin.max', x.maxSupply),
        extreme('det.coin.high', x.high, x.highDate),
        extreme('det.coin.low', x.low, x.lowDate),
      ),
      source: x.source,
      date: x.updated ? `${x.updated.slice(0, 16).replace('T', ' ')} UTC` : '',
    };
  },
};
