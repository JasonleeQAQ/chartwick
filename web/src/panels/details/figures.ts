import { formatVolume } from '../../core/format';
import { t } from '../../core/i18n';
import { h, setText } from '../../ui/dom';
import type { Stats } from './api';
import { line, percent, signOf, type Block, type Ctx, type Drawn } from './block';
import { priceNow } from './price';
import { valueLines } from './value';

const withStats = (draw: (c: Ctx, s: Stats) => Drawn | null) => (c: Ctx): ReturnType<Block['draw']> => {
  const s = c.get('stats');
  if (s === undefined) return 'wait';
  // The ranges above say that the source refused; once is enough.
  return s === null ? null : draw(c, s);
};

export const factsBlock: Block = {
  id: 'facts',
  draw: withStats((c, s) => {
    if (!s.day) return null;
    const { day } = s;
    const volume = (label: string, v: number | null): HTMLElement | null => (v === null ? null : line(c, { label: t(label), value: formatVolume(v) }));
    const beta = s.beta[0];
    const today = new Date().toISOString().slice(0, 10);
    const events = c.info?.kind === 'stock' ? c.get('events') : null;
    const next = events?.events?.find((e) => e.kind === 'earnings' && e.date >= today);
    const value = valueLines(c, s);
    value.tick(c.quote());
    return {
      body: h(
        'div',
        { class: 'dt-lines' },
        value.els,
        line(c, { label: t('det.open'), value: c.price(day.open), price: day.open }),
        day.before !== null && line(c, { label: t('det.before'), value: c.price(day.before), price: day.before }),
        volume('det.volume', day.volume),
        c.info?.hasVolume === false && line(c, { label: t('det.volume'), value: '—' }, t('watch.vol.none')),
        volume('det.volume10', s.volume10),
        volume('det.volume30', s.volume30),
        beta && line(c, { label: t('det.beta', { n: beta.years }), value: beta.value.toFixed(2) }, t(`det.beta.${beta.every}`, { n: beta.count })),
        next && line(c, { label: t('det.next'), value: next.expected ? `≈ ${next.date}` : next.date }, next.expected ? t('det.earnings.expected') : ''),
      ),
      source: Array.from(new Set([s.source, ...value.sources, ...(next ? (events?.sources ?? []) : [])])).join(', '),
      date: day.date,
      tick: value.tick,
    };
  }),
};

export const performanceBlock: Block = {
  id: 'performance',
  draw: withStats((c, s) => {
    if (s.spans.length === 0) return null;
    const tiles = s.spans.map((x) => {
      const text = h('b');
      const el = h('div', { class: 'dt-tile', tip: t('det.span.tip', { price: c.price(x.base), date: x.date }), data: { span: x.id } }, text, h('span', null, t(`det.span.${x.id}`)));
      c.item(el, () => ({ label: t(`det.span.${x.id}`), value: text.textContent ?? '', date: x.date }));
      return { el, text, base: x.base };
    });
    const tick = (): void => {
      const v = priceNow(c.quote(), s);
      for (const x of tiles) {
        const p = v ? 100 * (v.last / x.base - 1) : 0;
        // Of decades: thousands of percent
        setText(x.text, v ? percent(p, Math.abs(p) >= 1000 ? 0 : 2) : '—');
        x.el.dataset.sign = signOf(p);
      }
    };
    tick();
    return { body: h('div', { class: 'dt-tiles' }, tiles.map((x) => x.el)), source: s.source, date: s.day?.date, tick };
  }),
};

export const riskBlock: Block = {
  id: 'risk',
  draw: withStats((c, s) => {
    const swings = (['day', 'week', 'month', 'year'] as const).flatMap((k) => {
      const v = s.volatility[k];
      return v === null ? [] : [line(c, { label: t(`det.vol.${k}`), value: `${(100 * v).toFixed(2)}%` }, t(`det.vol.${k}.tip`))];
    });
    if (swings.length === 0 && s.beta.length === 0) return null;
    const [first] = s.beta;
    return {
      body: [
        h('div', { class: 'dt-lines' }, s.beta.map((b) => line(c, { label: t('det.beta', { n: b.years }), value: b.value.toFixed(2) }, t(`det.beta.${b.every}`, { n: b.count }))), swings),
        first && h('div', { class: 'dt-note' }, t(`det.beta.note.${first.every}`)),
      ],
      source: s.source,
      date: s.day?.date,
    };
  }),
};
