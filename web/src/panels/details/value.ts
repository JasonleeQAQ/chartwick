import { formatVolume } from '../../core/format';
import { t } from '../../core/i18n';
import type { QuoteItem } from '../../net/types';
import { h, setText } from '../../ui/dom';
import type { Stats } from './api';
import { line, type Ctx, type Item, type Plot } from './block';
import { today, yearOfDividends } from './dates';
import { plotsOf } from './plots';
import { priceNow } from './price';
import { epsHint, epsText, peAt, peHint } from './ratio';

/** Where the server's table of stocks has its prices from */
const TABLE = 'Sina';

/**
 * Market value, earnings a share of the last four quarters and the price to them, and the dividend
 * yield, the last two at the price that is shown. What is not known is left out, and a ratio that is
 * missing says why.
 */
export function valueLines(c: Ctx, s: Stats): { els: HTMLElement[]; sources: string[]; tick(q: QuoteItem | undefined): void } {
  if (!c.symbol.startsWith('US:')) return { els: [], sources: [], tick: () => undefined };
  const [m, events] = [c.get('market') ?? {}, c.get('events')];
  const known = events?.status === 'ok' ? events : null;
  const paid = yearOfDividends(known?.events ?? [], today());
  const moving = (label: string, tip: string, plots: Plot[]): { el: HTMLElement; value: HTMLElement } => {
    const value = h('b');
    return { value, el: c.item(h('div', { class: 'dt-line', ...(tip ? { tip } : {}) }, h('span', null, label), value), (): Item => ({ label, value: value.textContent ?? '', plots })) };
  };
  const ratio = m.pe !== undefined || m.peWhy ? moving(t('det.pe'), peHint(m), plotsOf('TTM', 'PRICE_EARNINGS')) : null;
  const rate = paid === null ? null : moving(t('det.yield'), t('det.yield.tip', { sum: Number(paid.toFixed(4)) }), [{ id: 'lib:dividend_yield', name: t('det.yield') }]);
  return {
    els: [
      m.cap ? line(c, { label: t('det.cap'), value: `${formatVolume(m.cap)} USD`, plots: plotsOf('TTM', 'MARKET_CAP') }) : null,
      m.eps ? line(c, { label: t('det.eps'), value: `${epsText(m.eps)} USD`, date: m.epsEnd, plots: plotsOf('TTM', 'EARNINGS_PER_SHARE_DILUTED') }, epsHint(m)) : null,
      ratio?.el ?? null,
      rate?.el ?? null,
    ].filter((x) => x !== null),
    sources: [...(m.cap || m.peFrom === 'quote' ? [TABLE] : []), ...(m.eps || m.peFrom === 'income' ? ['SEC'] : []), ...(paid !== null ? (known?.sources ?? []) : [])],
    tick(q) {
      const last = priceNow(q, s)?.last;
      if (ratio) setText(ratio.value, peAt(m, last)?.toFixed(2) ?? '—');
      if (rate && paid !== null) setText(rate.value, last ? `${((100 * paid) / last).toFixed(2)}%` : '—');
    },
  };
}
