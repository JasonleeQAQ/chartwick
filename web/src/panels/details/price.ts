import { clockOf, countdownText } from '../../chart/sessions';
import { formatPct, formatPrice, formatSigned, guessDecimals, shortSymbol } from '../../core/format';
import { t } from '../../core/i18n';
import { extOf } from '../../net/quotes';
import type { QuoteItem } from '../../net/types';
import { h, setText } from '../../ui/dom';
import { symbolLogo } from '../../ui/symbol-logo';
import type { Stats } from './api';
import { book } from './book';
import { futureLine } from './futures';
import { signOf, type Block, type Ctx } from './block';
import { industryOf } from './profile';

interface Now {
  last: number;
  /** The close before it, when there is one */
  before: number | null;
}

/** The live price, or that of the last bar. */
export function priceNow(q: QuoteItem | undefined, s: Stats | null | undefined): Now | null {
  if (q) return { last: q.last, before: q.open };
  return s?.day ? { last: s.day.close, before: s.day.before } : null;
}

function market(c: Ctx): string | null {
  const clock = clockOf(c.info);
  if (!clock.known) return null;
  const now = Date.now() / 1000;
  const phase = clock.phase(now);
  if (c.info?.hours?.allDay) return t(`market.${phase}`);
  const next = phase === 'regular' ? clock.barEnd(now, '1D') : clock.nextOpen(now);
  const time = next === null ? null : countdownText(next, now);
  return t(`market.${phase}`) + (time ? ` · ${t(phase === 'regular' ? 'market.closes' : 'market.opens', { time })}` : '');
}

export const priceBlock: Block = {
  id: 'price',
  draw(c) {
    const stats = c.get('stats');
    const code = shortSymbol(c.symbol);
    const { info } = c;
    const logo = symbolLogo();
    logo.set(c.symbol, code, info?.name);
    const last = h('strong', { class: 'dt-last' });
    const chg = h('span', { class: 'dt-chg' });
    const state = h('span');
    const dot = h('span', { class: 'market-dot' });
    const day = h('div', { class: 'dt-note' });
    const late = typeof info?.delay === 'number' ? t('watch.late.tip', { n: info.delay }) : info?.delay === 'unknown' ? t('watch.late.unknown') : '';
    const value = (): Now | null => priceNow(c.quote(), stats);
    const price = c.item(h('div', { class: 'dt-price' }, last, info?.currency && h('span', { class: 'dt-cur' }, info.currency)), () => ({
      label: t('det.last'),
      value: value() ? c.price((value() as Now).last) : '—',
      price: value()?.last,
    }));
    const extName = h('span');
    const extPrice = h('b');
    const extChange = h('span');
    const extra = c.item(h('div', { class: 'dt-ext' }, extName, extPrice, extChange), () => {
      const x = extOf(c.quote());
      return { label: extName.textContent ?? '', value: extPrice.textContent ?? '', ...(x ? { price: x.price } : {}) };
    });
    const future = futureLine(c);
    const change = c.item(chg, () => ({ label: t('det.change'), value: chg.textContent ?? '' }));
    const tick = (): void => {
      const v = value();
      setText(last, v ? c.price(v.last) : '—');
      const d = v?.before ? v.last - v.before : null;
      setText(chg, v && d !== null && v.before ? `${formatSigned(d, info?.decimals ?? guessDecimals(v.last))} (${formatPct(d / v.before)})` : '');
      chg.className = `dt-chg ${d === null ? '' : signOf(d)}`;
      const x = extOf(c.quote());
      extra.hidden = !x;
      if (x) {
        setText(extName, t(`market.${x.session}`));
        setText(extPrice, c.price(x.price));
        setText(extChange, formatPct(x.chg));
        extChange.className = signOf(x.chg);
      }
      future.tick();
      const m = market(c);
      const phase = clockOf(info).phase(Date.now() / 1000);
      dot.hidden = m === null;
      dot.dataset.phase = phase;
      setText(state, m ?? '');
      // Without a live price it is said of which day this one is.
      setText(day, !c.quote() && stats?.day ? t('det.closeOf', { date: stats.day.date }) : '');
      day.hidden = day.textContent === '';
    };
    tick();
    const name = info?.name && info.name !== code ? info.name : '';
    const us = c.symbol.startsWith('US:');
    const industry = us ? industryOf(c.get('profile')?.data, c.get('market')) : '';
    const place = [info?.exchange, industry || (info?.kind && t(`kind.${info.kind}`))].filter(Boolean).join(' · ');
    return {
      body: [
        h('div', { class: 'dt-name' }, logo.el, h('b', null, code), name && h('span', null, name)),
        place && h('div', { class: 'dt-note' }, place),
        price,
        change,
        extra,
        future.el,
        h('div', { class: 'dt-state' }, dot, state),
        late && h('div', { class: 'dt-note' }, h('span', { class: 'wl-late' }, t('watch.late')), late),
        info?.missing === 'today' && h('div', { class: 'dt-note' }, t('det.missing')),
        day,
      ],
      tick,
    };
  },
};

/** Low and high with the price between them. */
function range(c: Ctx, title: string, low: number, high: number, of: { low: string; high: string }, stats: Stats): { el: HTMLElement; tick(): void } {
  const mark = h('i', { class: 'dt-mark' });
  const fill = h('span', { class: 'dt-fill' });
  const end = (v: number, label: string, date: string): HTMLElement => c.item(h('b', { tip: date }, c.price(v)), () => ({ label, value: c.price(v), price: v, date }));
  return {
    el: h(
      'div',
      { class: 'dt-range' },
      h('div', { class: 'dt-range-text' }, end(low, `${title}: ${t('det.low')}`, of.low), h('span', null, title), end(high, `${title}: ${t('det.high')}`, of.high)),
      h('div', { class: 'dt-track' }, fill, mark),
    ),
    tick() {
      const v = priceNow(c.quote(), stats);
      mark.hidden = fill.hidden = !v || high <= low;
      if (v && (v.last > high || v.last < low)) book.outdated(c.symbol);
      if (!v || high <= low) return;
      const at = `${(100 * Math.max(0, Math.min(1, (v.last - low) / (high - low)))).toFixed(1)}%`;
      mark.style.left = at;
      fill.style.width = at;
    },
  };
}

export const rangesBlock: Block = {
  id: 'ranges',
  draw(c) {
    const s = c.get('stats');
    if (s === undefined) return 'wait';
    if (s === null) return 'failed';
    if (!s.day || !s.low52 || !s.high52) return null;
    const { date } = s.day;
    const bars = [
      range(c, t('det.range.day'), s.day.low, s.day.high, { low: date, high: date }, s),
      range(c, t('det.range.year'), s.low52.price, s.high52.price, { low: s.low52.date, high: s.high52.date }, s),
    ];
    const tick = (): void => bars.forEach((b) => b.tick());
    tick();
    return { body: bars.map((b) => b.el), source: s.source, date, tick };
  },
};

export const showPrice = (v: number, decimals: number | null | undefined): string => formatPrice(v, decimals ?? undefined);
