import { getLang, t } from '../../core/i18n';
import { h, setText } from '../../ui/dom';
import type { Seasons, SeasonYear } from './api';
import { percent, signOf, type Block, type Ctx } from './block';
import { detailSettings } from './settings';
import { steps, svg } from './svg';

/** The newest year first */
const COLORS = ['#2962ff', '#ff9800', '#9c27b0', '#00bcd4', '#e91e63', '#4caf50', '#795548', '#3f51b5', '#009688', '#c0a000'];
const colorOf = (n: number): string => COLORS[n % COLORS.length];
const DAYS = 366;
const PAD = { left: 4, right: 40, top: 8, bottom: 18 };
/** Rows of the table before the button for all of them */
const FEW = 10;

/** First day of each month in a leap year, from 1 */
export const MONTH_STARTS = Array.from({ length: 12 }, (_, m) => (Date.UTC(2000, m, 1) - Date.UTC(2000, 0, 1)) / 86_400_000 + 1);
const monthText = (m: number, style: 'narrow' | 'short'): string =>
  getLang() === 'zh' ? (style === 'short' ? `${m + 1}月` : String(m + 1)) : new Date(Date.UTC(2000, m, 1)).toLocaleString('en-US', { month: style, timeZone: 'UTC' });
const dayText = (day: number): string => new Date(Date.UTC(2000, 0, day)).toLocaleString(getLang() === 'zh' ? 'zh-CN' : 'en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });

/** The value of the last trading day up to `day`; undefined when the year had not come that far. */
export function valueAt(y: SeasonYear, day: number): number | undefined {
  if (y.days.length === 0 || day > y.days[y.days.length - 1][0] + 6) return undefined;
  let lo = 0;
  let hi = y.days.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (y.days[mid][0] > day) hi = mid;
    else lo = mid + 1;
  }
  return lo > 0 ? y.days[lo - 1][1] : 0;
}

function chart(c: Ctx, s: Seasons): HTMLElement {
  const known = s.years.filter((y) => y.days.length > 0);
  const chosen = detailSettings.get().years;
  const lines = known.flatMap((y, n) => (chosen.includes(n) ? [{ y, n }] : []));
  const width = Math.max(220, c.width - 24);
  const height = c.large ? 300 : 170;
  const all = lines.flatMap(({ y }) => y.days.map((d) => d[1]));
  const [min, max] = [Math.min(0, ...all), Math.max(0, ...all)];
  const span = max - min || 1;
  const x = (day: number): number => PAD.left + ((day - 1) / (DAYS - 1)) * (width - PAD.left - PAD.right);
  const y = (v: number): number => PAD.top + ((max - v) / span) * (height - PAD.top - PAD.bottom);
  const cross = svg('line', { y1: String(PAD.top), y2: String(height - PAD.bottom), class: 'dt-cross', visibility: 'hidden' });
  const picture = svg(
    'svg',
    { viewBox: `0 0 ${width} ${height}`, width: String(width), height: String(height), class: 'dt-seasons', role: 'img', 'aria-label': t('det.seasons') },
    ...steps(min, max, 4).flatMap((v) => [
      svg('line', { x1: String(PAD.left), x2: String(width - PAD.right), y1: String(y(v)), y2: String(y(v)), class: v === 0 ? 'dt-zero' : 'dt-grid' }),
      svg('text', { x: String(width - PAD.right + 4), y: String(y(v) + 3.5) }, `${Number(v.toFixed(2))}%`),
    ]),
    ...MONTH_STARTS.map((d, m) => svg('text', { x: String((x(d) + x(MONTH_STARTS[m + 1] ?? DAYS)) / 2), y: String(height - 5), 'text-anchor': 'middle' }, monthText(m, 'narrow'))),
    // The newest lies on top.
    ...lines
      .slice()
      .reverse()
      .map(({ y: of, n }) => svg('polyline', { points: [`${x(1)},${y(0)}`, ...of.days.map(([d, v]) => `${x(d).toFixed(1)},${y(v).toFixed(1)}`)].join(' '), stroke: colorOf(n), 'stroke-width': n === 0 ? '2.2' : '1.3', class: 'dt-year' })),
    cross,
  );
  const when = h('span', { class: 'dt-when' });
  const chips = known.slice(0, FEW).map((of, n) => {
    const on = chosen.includes(n);
    const value = h('span', { class: 'dt-year-value' });
    const el = h(
      'button',
      { type: 'button', class: `dt-chip${on ? ' on' : ''}`, 'aria-pressed': String(on), data: { year: String(of.year) }, on: { click: () => detailSettings.set({ years: on ? chosen.filter((k) => k !== n) : [...chosen, n].sort((a, b) => a - b) }) } },
      h('i', { style: { background: on ? colorOf(n) : 'var(--border-strong)' } }),
      of.year,
      value,
    );
    c.item(el, () => ({ label: String(of.year), value: value.textContent || percent(of.total ?? 0) }));
    return { el, value, of, on };
  });
  const show = (day: number | null): void => {
    setText(when, day === null ? t('det.seasons.since') : dayText(day));
    for (const x of chips) {
      const v = day === null ? (x.of.total ?? undefined) : valueAt(x.of, day);
      setText(x.value, x.on && v !== undefined ? percent(v, 1) : '');
      x.value.className = `dt-year-value ${signOf(v ?? 0)}`;
    }
  };
  show(null);
  picture.addEventListener('pointermove', (ev) => {
    const box = picture.getBoundingClientRect();
    const px = ((ev.clientX - box.left) / box.width) * width;
    const day = Math.round(Math.max(1, Math.min(DAYS, 1 + ((px - PAD.left) / (width - PAD.left - PAD.right)) * (DAYS - 1))));
    for (const k of ['x1', 'x2']) cross.setAttribute(k, x(day).toFixed(1));
    cross.setAttribute('visibility', 'visible');
    show(day);
  });
  picture.addEventListener('pointerleave', () => {
    cross.setAttribute('visibility', 'hidden');
    show(null);
  });
  return h('div', null, picture, when, h('div', { class: 'dt-chips wrap' }, chips.map((x) => x.el)));
}

let whole = false;

function table(c: Ctx, s: Seasons, redraw: () => void): HTMLElement {
  const months = Array.from({ length: 12 }, (_, m) => m);
  const cell = (v: number | null, label: string, cls = ''): HTMLElement => {
    if (v === null) return h('td', { class: cls });
    const strength = Math.round(12 + 48 * Math.min(1, Math.abs(v) / 12));
    const color = v === 0 ? 'transparent' : `color-mix(in srgb, var(--${v > 0 ? 'up' : 'down'}) ${strength}%, transparent)`;
    return c.item(h('td', { class: cls, style: { background: color } }, v.toFixed(1)), () => ({ label, value: percent(v) }));
  };
  const known = s.years.filter((y) => y.total !== null || y.months.some((m) => m !== null));
  const rows = whole || c.large ? known : known.slice(0, FEW);
  return h(
    'div',
    null,
    h(
      'div',
      { class: 'dt-scroll' },
      h(
        'table',
        { class: 'dt-months' },
        h('thead', null, h('tr', null, h('th'), months.map((m) => h('th', null, monthText(m, 'short'))), h('th', null, t('det.seasons.year')))),
        h(
          'tbody',
          null,
          rows.map((y) =>
            h(
              'tr',
              null,
              h('th', null, y.year),
              y.months.map((v, m) => cell(v, `${y.year}-${String(m + 1).padStart(2, '0')}`, s.running === `${y.year}-${String(m + 1).padStart(2, '0')}` ? 'running' : '')),
              cell(y.total, String(y.year), 'total'),
            ),
          ),
        ),
        h(
          'tfoot',
          null,
          h('tr', null, h('th', null, t('det.seasons.mean')), months.map((m) => cell(s.months[m].mean, `${t('det.seasons.mean')} ${monthText(m, 'short')}`)), h('td')),
          h('tr', null, h('th', null, t('det.seasons.up')), months.map((m) => h('td', { tip: t('det.seasons.of', { n: s.months[m].years }) }, s.months[m].up === null ? '' : `${Math.round(100 * (s.months[m].up as number))}%`)), h('td')),
        ),
      ),
    ),
    known.length > FEW && !c.large &&
      h('button', { type: 'button', class: 'btn sm dt-more', data: { act: 'all-years' }, on: { click: () => { whole = !whole; redraw(); } } }, t(whole ? 'det.seasons.few' : 'det.seasons.all', { n: known.length })),
    s.running && h('div', { class: 'dt-note' }, t('det.seasons.running', { month: s.running })),
  );
}

export const seasonsBlock = (redraw: () => void): Block => ({
  id: 'seasons',
  draw(c) {
    const s = c.get('seasons');
    if (s === undefined) return 'wait';
    // Both are made of the same bars: one message for them.
    if (s === null) return c.get('stats') === null ? null : 'failed';
    if (!s.years.some((y) => y.days.length > 0)) return null;
    const { seasons: mode } = detailSettings.get();
    return {
      body: [
        !c.large && h(
          'div',
          { class: 'dt-chips', role: 'group' },
          (['chart', 'table'] as const).map((m) => h('button', { type: 'button', class: `dt-chip${m === mode ? ' on' : ''}`, 'aria-pressed': String(m === mode), data: { mode: m }, on: { click: () => detailSettings.set({ seasons: m }) } }, t(`det.seasons.${m}`))),
        ),
        (c.large || mode === 'chart') && chart(c, s),
        (c.large || mode === 'table') && table(c, s, redraw),
      ],
      source: s.source,
      date: new Date(s.asOf * 1000).toISOString().slice(0, 10),
    };
  },
});
