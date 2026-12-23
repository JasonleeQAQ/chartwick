import './breadth.css';
import './breadth-messages';
import { t } from '../../core/i18n';
import { prefs } from '../../core/store';
import { isAbort, request } from '../../net/api';
import { h } from '../../ui/dom';
import { drawCourse, MODES, SPANS, type Course, type Mode } from './breadth-chart';
import { Poll } from './data';
import { sectorName } from './format';
import { bar } from './movers-cards';
import type { StockReply } from './types';

interface Group {
  id: string;
  count: number;
  up: number;
  down: number;
  same: number;
  /** Those that have a year of days: only they have a high and a low */
  year: number;
  high: number;
  low: number;
  above20: number | null;
  above50: number | null;
  above200: number | null;
}

/** `GET /api/markets/breadth` */
interface Reply {
  state: StockReply['state'];
  day?: string;
  live?: boolean;
  left?: number;
  groups: Group[];
  course?: Course;
}

const chosen = {
  get group(): string {
    const v = prefs.get<unknown>('markets.breadth.group', 'all');
    return typeof v === 'string' && /^[a-z0-9]{1,16}$/.test(v) ? v : 'all';
  },
  get mode(): Mode {
    const v = prefs.get<unknown>('markets.breadth.mode', 'above');
    return MODES.find((m) => m === v) ?? 'above';
  },
};

const nameOf = (id: string): string => (id === 'all' || id === 'ndx' ? t(`mkt.br.${id}`) : /^\d/.test(id) ? t(`mkt.index.${id}`) : sectorName(id));

const aboveCell = (v: number | null): HTMLElement =>
  h('div', { class: 'mk-cell num br-share', role: 'gridcell' }, v !== null && h('span', { class: 'br-meter' }, h('i', { style: { width: `${v}%` } })), h('span', null, v === null ? '—' : `${v.toFixed(1)}%`));

export interface Section {
  el: HTMLElement;
  refresh(): void;
  destroy(): void;
}

/** How many of the US stocks are above their averages, rise and fall, by index and sector, and one of these over a year. */
export function createBreadth(): Section {
  let last: Reply | null = null;
  let failed = false;
  let asking: AbortController | null = null;
  let width = 0;

  const day = h('span', { class: 'mv-quiet' });
  const table = h('div', { class: 'br-table', role: 'grid', 'aria-label': t('mkt.br.title') });
  const chart = h('div', { class: 'br-area' });
  const name = h('strong');
  const modes = h('div', { class: 'mk-markets', role: 'group', 'aria-label': t('mkt.br.mode') });
  const el = h(
    'section',
    { class: 'br', hidden: true },
    h('div', { class: 'br-head' }, h('h2', { tip: t('mkt.br.about') }, t('mkt.br.title')), day),
    h('div', { class: 'br-parts' }, h('div', { class: 'br-side' }, h('div', { class: 'br-of' }, name, modes), chart), table),
  );

  const drawChart = (): void => {
    const course = last?.course;
    if (!last || !width) return;
    if (!course || course.group !== chosen.group) chart.replaceChildren(h('p', { class: 'br-none' }, course ? '' : t('mkt.br.waits')));
    else chart.replaceChildren(drawCourse(course, chosen.mode, width, 220, `${t('mkt.br.title')}: ${nameOf(course.group)}`));
  };

  const drawTable = (groups: Group[]): void => {
    const had = document.activeElement instanceof HTMLElement && table.contains(document.activeElement) ? document.activeElement.dataset.breadth : undefined;
    const head = (id: string, cls = ' num', tip?: string): HTMLElement => h('div', { class: `mk-cell${cls}`, role: 'columnheader', tip }, t(`mkt.br.col.${id}`));
    table.replaceChildren(
      h('div', { class: 'mv-tr mv-th br-tr', role: 'row' }, head('group', ' mv-group'), SPANS.map((n) => head(String(n), ' num', t('mkt.br.tip.above', { n }))), head('up'), head('high'), head('low'), head('count')),
      ...groups.map((g) => {
        const choose = (): void => prefs.set('markets.breadth.group', g.id);
        const on = g.id === chosen.group;
        const ends = (v: number): string => (g.year > 0 ? String(v) : '—');
        return h(
          'div',
          { class: `mv-tr br-tr${on ? ' on' : ''}`, role: 'row', tabIndex: 0, 'aria-selected': String(on), data: { breadth: g.id }, on: { click: choose, keydown: (ev) => ev.key === 'Enter' && choose() } },
          h('div', { class: 'mk-cell mv-group', role: 'gridcell' }, nameOf(g.id)),
          SPANS.map((n) => aboveCell(g[`above${n}`])),
          h('div', { class: 'mk-cell num', role: 'gridcell' }, bar(g.up, g.down)),
          h('div', { class: 'mk-cell num', role: 'gridcell' }, ends(g.high)),
          h('div', { class: 'mk-cell num', role: 'gridcell' }, ends(g.low)),
          h('div', { class: 'mk-cell num', role: 'gridcell' }, String(g.count)),
        );
      }),
    );
    if (had) table.querySelector<HTMLElement>(`[data-breadth="${CSS.escape(had)}"]`)?.focus({ preventScroll: true });
  };

  const draw = (): void => {
    name.textContent = nameOf(chosen.group);
    modes.replaceChildren(
      ...MODES.map((m) =>
        h('button', { type: 'button', class: `mk-market${m === chosen.mode ? ' active' : ''}`, 'aria-pressed': String(m === chosen.mode), data: { mode: m }, on: { click: () => prefs.set('markets.breadth.mode', m) } }, t(`mkt.br.mode.${m}`)),
      ),
    );
    el.hidden = !last || last.groups.length === 0;
    if (!last) return;
    day.textContent = [last.live ? t('mkt.br.live', { day: last.day ?? '' }) : last.day, last.left && t('mkt.br.left', { n: last.left }), failed && t('mkt.br.failed')].filter(Boolean).join(' · ');
    drawTable(last.groups);
    drawChart();
  };

  const load = (): void => {
    asking?.abort();
    const own = new AbortController();
    asking = own;
    const answered = (state: StockReply['state']): void => {
      poll.answered(state);
      draw();
    };
    request<Reply>(`/api/markets/breadth?group=${chosen.group}`, { signal: own.signal }).then(
      (r) => {
        if (own.signal.aborted) return;
        [last, failed] = [r, false];
        answered(r.state);
      },
      (err: Error) => {
        if (own.signal.aborted || isAbort(err)) return;
        failed = true;
        answered('ok');
      },
    );
  };
  const poll = new Poll(load);
  const size = new ResizeObserver(([entry]) => {
    const now = Math.floor(entry.contentRect.width);
    if (now === width) return;
    width = now;
    drawChart();
  });
  size.observe(chart);
  const off = [
    prefs.on('markets.breadth.group', () => {
      draw();
      load();
    }),
    prefs.on('markets.breadth.mode', draw),
  ];
  load();
  return {
    el,
    refresh: load,
    destroy() {
      off.forEach((f) => f());
      size.disconnect();
      poll.destroy();
      asking?.abort();
    },
  };
}
