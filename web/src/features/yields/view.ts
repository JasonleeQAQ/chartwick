import { commands, type Command } from '../../core/commands';
import { contextMenus, type ContextEntry } from '../../core/contextmenu';
import { t } from '../../core/i18n';
import { isAbort, request } from '../../net/api';
import { writeText } from '../../ui/clipboard';
import { menuTarget } from '../../ui/contextmenu';
import { h, setText } from '../../ui/dom';
import { saveFile } from '../../ui/download';
import { icon } from '../../ui/icons';
import { toast } from '../../ui/toast';
import { Again } from '../calendar/parts';
import { dateText, isDate, monthText } from '../calendar/week';
import type { View } from '../markets/page';
import type { Status } from '../markets/status';
import { toCsv, toTabs } from '../paper/csv';
import { createPlot, legendOf } from '../strategy/plot';
import { below, less, monthsBefore, PAIRS, RANGES, signed, type CurvesReply, type SpreadReply } from './model';
import './page-messages';
import './yields.css';

const COLOUR = ['--yld-1', '--yld-2', '--yld-3', '--yld-4'] as const;
const full = (date: string): string => dateText(date, 0);
const percent = (v: number | null | undefined): string => (v === null || v === undefined ? '—' : `${v.toFixed(2)}%`);
const DAY = 86_400_000;

type Which = 'curve' | 'spread';
interface Arg {
  which?: Which;
  pair?: number;
  years?: number;
}
const read = (raw: unknown): Arg => (raw ?? {}) as Arg;

/** What the US state pays for loans of each length, and how far long and short ones are apart. */
export function createYields(status: Status): View {
  let curves: CurvesReply | null = null;
  let spread: SpreadReply | null = null;
  let pair = 0;
  let years: number = 0;
  let own = '';
  const failed: Partial<Record<Which, string>> = {};
  const asking: Partial<Record<Which, AbortController>> = {};

  const notice = h('div', { class: 'mk-notice', role: 'alert', hidden: true });
  const tiles = h('div', { class: 'yld-tiles' });
  const legend = h('div', { class: 'yld-legend' });
  const curvePlot = createPlot({ label: t('yld.curve') });
  const spreadPlot = createPlot({ label: t('yld.spread.title') });
  const table = h('div', { class: 'yld-table' });
  const now = h('span', { class: 'yld-now' });
  const reading = h('span', { class: 'yld-muted' });
  const field = h('input', { type: 'date', class: 'field', min: '1990-01-02', 'aria-label': t('yld.pick'), data: { act: 'date' }, on: { change: () => setOwn(field.value) } });
  const clear = h('button', { type: 'button', class: 'icon-btn sm', tip: t('yld.pick.clear'), data: { act: 'clear' }, on: { click: () => setOwn('') } }, icon('x'));
  const chip = (text: string, command: string, arg: Arg, data: Record<string, string>): HTMLButtonElement => h('button', { type: 'button', class: 'mk-pill', data, on: { click: () => commands.run(command, arg) } }, text);
  const pairs = PAIRS.map(([a, b], i) => chip(`${a} − ${b}`, 'yields.pair', { pair: i }, { pair: String(i) }));
  const spans = RANGES.map((n) => chip(t(`yld.range.${n}`), 'yields.range', { years: n }, { years: String(n) }));

  /** Each curve with its name, the latest first */
  const named = (): Array<{ name: string; date: string; values: Array<number | null>; color: string }> => {
    const list = curves?.curves ?? [];
    const names = ['yld.today', 'yld.month', 'yld.year'];
    const wanted = ['', monthsBefore(curves?.latest ?? '1990-02-01', 1), monthsBefore(curves?.latest ?? '1991-01-01', 12), own];
    return wanted.flatMap((asked, i) => {
      if (i === 3 && !own) return [];
      const c = i === 0 ? list[0] : list.find((x) => x.asked === asked);
      return c ? [{ name: i === 3 ? full(c.date) : t(names[i]), date: c.date, values: c.values, color: COLOUR[i] }] : [];
    });
  };
  const visible = (): { dates: string[]; values: number[]; a: number[]; b: number[] } => {
    const s = spread;
    if (!s) return { dates: [], values: [], a: [], b: [] };
    const from = years === 0 ? '' : monthsBefore(s.dates.at(-1) ?? '1990-01-02', years * 12);
    const i = Math.max(0, s.dates.findIndex((d) => d >= from));
    const [a, b] = [s.a.slice(i), s.b.slice(i)];
    return { dates: s.dates.slice(i), a, b, values: a.map((v, k) => less(v, b[k]) ?? 0) };
  };
  const values = (which: Which): { name: string; head: string[]; rows: string[][] } => {
    if (which === 'spread') {
      const v = visible();
      const [a, b] = PAIRS[pair];
      return { name: `spread-${a}-${b}`, head: [t('yld.date'), a, b, t('yld.spread', { a, b })], rows: v.dates.map((d, i) => [d, String(v.a[i]), String(v.b[i]), String(v.values[i])]) };
    }
    const list = named();
    return { name: `yields-${curves?.latest ?? ''}`, head: [t('yld.date'), ...(curves?.terms ?? [])], rows: list.map((c) => [c.date, ...c.values.map((v) => (v === null ? '' : String(v)))]) };
  };

  const say = (): void => {
    const silent = curves?.state === 'unavailable';
    const text = failed.curve ?? failed.spread ?? (silent ? (curves?.latest ? t('yld.unavailable', { date: full(curves.latest) }) : t('yld.unavailable.empty')) : '');
    notice.hidden = text === '';
    setText(notice, text);
    status.plain(curves?.latest ? t('yld.source', { date: full(curves.latest) }) : curves || failed.curve ? '' : t('yld.loading'));
  };

  const drawCurve = (): void => {
    say();
    const list = named();
    const terms = curves?.terms ?? [];
    clear.hidden = own === '';
    legend.replaceChildren(legendOf(list.map((c) => ({ label: c.name === full(c.date) ? c.name : `${c.name} · ${full(c.date)}`, color: c.color }))));
    curvePlot.set({
      n: list.length > 0 ? terms.length : 0,
      categories: true,
      // The latest lies on top.
      panes: [{ share: 1, format: (v) => `${v.toFixed(2)}%`, series: [...list].reverse().map((c) => ({ label: c.name, color: c.color, kind: 'line', dots: true, ...points(c.values) })) }],
      label: (i) => terms[i],
      tip: (i) => ({ title: terms[i], rows: list.map((c) => ({ label: c.name, value: percent(c.values[i]), color: c.color })) }),
    });
    const [today, month, year] = [list[0], list.find((c) => c.color === COLOUR[1]), list.find((c) => c.color === COLOUR[2])];
    const row = (name: string, date: string, cells: string[], cls = '', color = ''): HTMLElement => h('tr', { class: cls }, h('th', { scope: 'row' }, color ? h('i', { class: 'st-dot', style: { background: `var(${color})` } }) : null, h('span', null, name), date ? h('small', null, date) : null), cells.map((x) => h('td', null, x)));
    const change = (name: string, of: typeof today | undefined): HTMLElement | null => (of ? row(name, '', terms.map((_, i) => signed(less(today.values[i], of.values[i]))), 'yld-diff') : null);
    table.replaceChildren(
      ...(today
        ? [
            h(
              'table',
              null,
              h('thead', null, h('tr', null, h('th', { scope: 'col' }, t('yld.term')), terms.map((x) => h('th', { scope: 'col' }, x)))),
              h('tbody', null, list.map((c) => row(c.name, c.name === full(c.date) ? '' : full(c.date), c.values.map((v) => (v === null ? '—' : v.toFixed(2))), '', c.color)), change(t('yld.change.month'), month), change(t('yld.change.year'), year)),
            ),
          ]
        : []),
    );
    tiles.replaceChildren(
      ...(today
        ? ['3M', '2Y', '10Y', '30Y'].map((x) => {
            const i = terms.indexOf(x);
            const by = less(today.values[i], month?.values[i]);
            return h('div', { class: 'yld-tile', data: { term: x } }, h('span', null, x), h('b', null, percent(today.values[i])), h('small', null, by === null ? '' : `${t('yld.change.month')} ${signed(by)}`));
          })
        : []),
    );
  };

  const drawSpread = (): void => {
    say();
    pairs.forEach((b, i) => press(b, i === pair));
    spans.forEach((b, i) => press(b, RANGES[i] === years));
    const v = visible();
    const [a, b] = PAIRS[pair];
    const name = t('yld.spread', { a, b });
    const last = v.values.at(-1);
    setText(now, last === undefined ? '' : `${name}: ${t('yld.points', { n: signed(last) })}`);
    setText(reading, spread?.missing ? t('yld.missing', { n: spread.missing }) : !spread && !failed.spread ? t('yld.loading') : '');
    const long = v.dates.length > 0 && Date.parse(v.dates.at(-1) as string) - Date.parse(v.dates[0]) > 4000 * DAY;
    spreadPlot.set({
      n: v.dates.length,
      bands: below(v.values).map((x) => ({ from: Math.max(0, x.from - 0.5), to: Math.min(v.dates.length - 1, x.to + 0.5), color: '--down-soft' })),
      panes: [{ share: 1, level: 0, format: (x) => x.toFixed(2), series: [{ label: name, color: COLOUR[0], kind: 'line', y: v.values }] }],
      label: (i) => (long ? v.dates[i].slice(0, 4) : monthText(v.dates[i])),
      tip: (i) => ({ title: full(v.dates[i]), rows: [{ label: name, value: signed(v.values[i]), color: COLOUR[0] }, { label: a, value: percent(v.a[i]) }, { label: b, value: percent(v.b[i]) }] }),
    });
  };

  const ask = <T>(which: Which, path: string, got: (r: T) => void): void => {
    asking[which]?.abort();
    const one = (asking[which] = new AbortController());
    request<T>(path, { signal: one.signal }).then(
      (r) => {
        if (one.signal.aborted) return;
        delete failed[which];
        got(r);
      },
      (err: Error) => {
        if (one.signal.aborted || isAbort(err)) return;
        failed[which] = t('yld.failed', { error: err.message });
        (which === 'curve' ? drawCurve : drawSpread)();
        again[which].in(60_000);
      },
    );
  };
  const rest = (r: { state: string; next?: number }): number => (r.state === 'unavailable' ? Math.max(15_000, (r.next ?? 0) * 1000 - Date.now() + 1_000) : 1_800_000);
  const loadCurves = (): void => {
    const base = curves?.latest ?? new Date().toISOString().slice(0, 10);
    const dates = [monthsBefore(base, 1), monthsBefore(base, 12), own].filter(Boolean);
    ask<CurvesReply>('curve', `/api/yields?${dates.map((d) => `date=${d}`).join('&')}`, (r) => {
      const known = curves?.latest;
      curves = r;
      // "A month ago" counts from the last day there is, which the first answer tells.
      if (r.latest && r.latest !== known && r.latest !== base) return loadCurves();
      drawCurve();
      again.curve.in(rest(r));
    });
  };
  const loadSpread = (): void => {
    const [a, b] = PAIRS[pair];
    ask<SpreadReply>('spread', `/api/yields/spread?a=${a}&b=${b}`, (r) => {
      spread = r;
      drawSpread();
      again.spread.in(r.missing && r.state === 'ok' ? 700 : rest(r));
    });
  };
  const again = { curve: new Again(loadCurves), spread: new Again(loadSpread) };
  function setOwn(date: string): void {
    own = isDate(date) && date >= '1990-01-02' ? date : '';
    if (field.value !== own) field.value = own;
    drawCurve();
    loadCurves();
  }

  const curveBox = h(
    'section',
    { class: 'yld-box', data: { chart: 'curve' }, 'aria-label': t('yld.curve') },
    h('div', { class: 'yld-head' }, h('h2', null, t('yld.curve')), legend, h('span', { class: 'spacer' }), h('label', { class: 'yld-own' }, t('yld.pick'), field), clear),
    curvePlot.el,
    table,
  );
  const spreadBox = h(
    'section',
    { class: 'yld-box', data: { chart: 'spread' }, 'aria-label': t('yld.spread.title') },
    h('div', { class: 'yld-head' }, h('h2', null, t('yld.spread.title')), now, reading, h('span', { class: 'spacer' }), h('div', { class: 'yld-chips' }, pairs), h('div', { class: 'yld-chips' }, spans)),
    spreadPlot.el,
    h('p', { class: 'yld-muted yld-key' }, h('i'), t('yld.inverted')),
  );
  menuTarget(curveBox, () => ({ target: 'yields.chart', data: { which: 'curve' }, title: t('yld.curve') }));
  menuTarget(spreadBox, () => ({ target: 'yields.chart', data: { which: 'spread' }, title: t('yld.spread.title') }));

  const hidden = { category: 'view', hidden: true } as const;
  const has = (raw: unknown): boolean => values(read(raw).which ?? 'curve').rows.length > 0;
  const list: Command[] = [
    { ...hidden, id: 'yields.pair', title: 'yld.pair', checked: (raw) => read(raw).pair === pair, run: (raw) => {
      pair = read(raw).pair ?? 0;
      spread = null;
      drawSpread();
      loadSpread();
    } },
    { ...hidden, id: 'yields.range', title: 'yld.range', checked: (raw) => read(raw).years === years, run: (raw) => {
      years = read(raw).years ?? 0;
      drawSpread();
    } },
    { ...hidden, id: 'yields.clear', title: 'yld.pick.clear', icon: 'x', when: () => own !== '', run: () => setOwn('') },
    { ...hidden, id: 'yields.copy', title: 'yld.copy', icon: 'copy', when: has, run: async (raw) => {
      const v = values(read(raw).which ?? 'curve');
      await writeText([v.head, ...v.rows].map(toTabs).join('\n'));
      toast({ title: t('yld.copied'), timeout: 2000 });
    } },
    { ...hidden, id: 'yields.export', title: 'yld.export', icon: 'download', when: has, run: (raw) => {
      const v = values(read(raw).which ?? 'curve');
      saveFile(`${v.name}.csv`, new Blob([toCsv(v.head, v.rows)], { type: 'text/csv;charset=utf-8' }));
    } },
    { ...hidden, id: 'yields.picture', title: 'yld.picture', icon: 'camera', when: has, run: async (raw) => {
      const which = read(raw).which ?? 'curve';
      const blob = await new Promise<Blob | null>((ok) => (which === 'curve' ? curvePlot : spreadPlot).image().toBlob(ok, 'image/png'));
      if (blob) saveFile(`${values(which).name}.png`, blob);
    } },
  ];
  const cmd = (command: string, arg: Arg, look: object = {}): ContextEntry => ({ command, arg, ...look });
  const off = [
    commands.register(list),
    contextMenus.register('yields.chart', (x) => {
      const { which } = x.data as { which: Which };
      return [
        { id: 'look', order: 20, items: which === 'curve' ? [cmd('yields.clear', {})] : [
          { label: 'yld.pair', icon: 'indicators', submenu: PAIRS.map(([a, b], i) => cmd('yields.pair', { pair: i }, { label: `${a} − ${b}` })) },
          { label: 'yld.range', icon: 'calendar', submenu: RANGES.map((n) => cmd('yields.range', { years: n }, { label: `yld.range.${n}` })) },
        ] },
        { id: 'edit', order: 50, items: [cmd('yields.copy', { which })] },
        { id: 'file', order: 80, items: [cmd('yields.export', { which }), cmd('yields.picture', { which }), { command: 'markets.refresh' }] },
      ];
    }),
  ];

  drawCurve();
  drawSpread();
  loadCurves();
  loadSpread();
  return {
    el: h('div', { class: 'mk-view yld' }, notice, h('div', { class: 'yld-scroll', tabIndex: -1 }, tiles, curveBox, spreadBox, h('p', { class: 'yld-muted' }, t('yld.note')))),
    refresh: () => {
      loadCurves();
      loadSpread();
    },
    destroy: () => {
      off.forEach((f) => f());
      Object.values(asking).forEach((x) => x?.abort());
      again.curve.destroy();
      again.spread.destroy();
      curvePlot.destroy();
      spreadPlot.destroy();
    },
  };
}

const press = (b: HTMLElement, on: boolean): void => {
  b.classList.toggle('on', on);
  b.setAttribute('aria-pressed', String(on));
};

/** Only the terms there were: a line goes on over one that was not issued. */
function points(values: ReadonlyArray<number | null>): { x: number[]; y: number[] } {
  const x: number[] = [];
  const y: number[] = [];
  values.forEach((v, i) => {
    if (v === null) return;
    x.push(i);
    y.push(v);
  });
  return { x, y };
}
