import { commands } from '../../core/commands';
import { t } from '../../core/i18n';
import { request } from '../../net/api';
import { menuTarget } from '../../ui/contextmenu';
import { dateField } from '../../ui/date-field';
import { h, setText } from '../../ui/dom';
import { icon } from '../../ui/icons';
import { dateText, isDate, monthText } from '../calendar/week';
import { nameOf } from '../economy/look';
import type { View } from '../markets/page';
import type { Status } from '../markets/status';
import { createPlot, legendOf } from '../strategy/plot';
import { hasYields, MARKETS, yieldsOf, type MarketCode } from './countries';
import { Feed } from './feed';
import { BETWEEN, registerYieldsMenus, type Arg, type Sheet, type Which } from './menus';
import { below, less, monthsBefore, onTerms, PAIRS, RANGES, signed, termsOf, together, type Market, type Rows } from './model';
import './page-messages';
import './yields.css';

const COLOUR = ['--yld-1', '--yld-2', '--yld-3', '--yld-4'] as const;
const full = (date: string): string => dateText(date, 0);
const percent = (v: number | null | undefined): string => (v === null || v === undefined ? '—' : `${v.toFixed(2)}%`);
const DAY = 86_400_000;

interface Curve {
  code: MarketCode;
  name: string;
  /** Beside the name in the table, '' when the name is the date */
  date: string;
  day: string;
  kind: 'latest' | 'month' | 'year' | 'own';
  /** On the terms of the picture */
  values: Array<number | null>;
  color: string;
  dash?: readonly number[];
}

/** What was chosen, as long as the page is loaded: one comes back to it from a chart. */
let left = { pair: 0, years: 0, own: '' };

/** What a state pays for loans of each length, and how far long and short ones are apart; two states beside each other. */
export function createYields(status: Status): View {
  let facts = new Map<MarketCode, Market>();
  let { pair, years, own } = left;
  const drawn = { curve: () => drawCurve(), spread: () => drawSpread() };
  let first = new Feed(yieldsOf.get().country, drawn);
  let second: Feed | null = null;

  const notice = h('div', { class: 'mk-notice', role: 'alert', hidden: true });
  const tiles = h('div', { class: 'yld-tiles' });
  const legend = h('div', { class: 'yld-legend' });
  const curvePlot = createPlot({ label: t('yld.curve') });
  const spreadPlot = createPlot({ label: t('yld.spread.title') });
  const table = h('div', { class: 'yld-table' });
  const now = h('span', { class: 'yld-now' });
  const reading = h('span', { class: 'yld-muted', data: { is: 'reading' } });
  const notes = h('div', { class: 'yld-notes' });
  const field = dateField('', { time: false, today: new Date().toISOString().slice(0, 10) });
  field.input.required = false;
  field.input.setAttribute('aria-label', t('yld.pick'));
  field.input.dataset.act = 'date';
  field.input.addEventListener('change', () => (field.value() !== null || field.input.value.trim() === '') && setOwn(field.value() ?? ''));
  const clear = h('button', { type: 'button', class: 'icon-btn sm', tip: t('yld.pick.clear'), data: { act: 'clear' }, on: { click: () => setOwn('') } }, icon('x'));
  const chip = (command: string, arg: Arg, data: Record<string, string>): HTMLButtonElement => h('button', { type: 'button', class: 'mk-pill', data, on: { click: () => commands.run(command, arg) } });
  const pairs = [...PAIRS, BETWEEN].map((_, i) => chip('yields.pair', { pair: i }, { pair: String(i) }));
  const spans = RANGES.map((n) => chip('yields.range', { years: n }, { years: String(n) }));
  const countries = h('div', { class: 'mk-markets', role: 'group', 'aria-label': t('yld.country') }, MARKETS.map((c) => h('button', { type: 'button', class: 'mk-market', data: { country: c }, on: { click: () => commands.run('yields.of', c) } }, nameOf(c))));
  const other = h('select', { class: 'field', 'aria-label': t('yld.with'), data: { act: 'with' }, on: { change: () => commands.run('yields.with', other.value) } });

  const both = (): Feed[] => (second ? [first, second] : [first]);
  const terms = (): string[] => (second ? termsOf(first.curves?.terms ?? [], second.curves?.terms ?? []) : (first.curves?.terms ?? []));
  const possible = (): number[] => {
    const has = (x: string): boolean => both().every((f) => !f.curves || f.curves.terms.includes(x));
    return [...PAIRS.flatMap(([a, b], i) => (has(a) && has(b) ? [i] : [])), ...(second ? [BETWEEN] : [])];
  };
  /** The two terms that are read; between two countries only the long one counts. */
  const asked = (): readonly [string, string] => PAIRS[pair] ?? PAIRS[0];
  const pairName = (i: number): string => (i === BETWEEN ? t('yld.between.short', { a: first.code, b: second?.code ?? '' }) : PAIRS[i].join(' − '));
  const since = (): number => Math.min(...both().map((f) => facts.get(f.code)?.first ?? 1990));
  const rangeName = (n: number): string => t(`yld.range.${n}`, { year: since() });

  /** Each curve with its name, the latest first; of two countries the latest and one earlier day, in the same colour with strokes */
  const named = (): Curve[] => {
    const all = terms();
    return both().flatMap((f, k) => {
      const r = f.curves;
      if (!r) return [];
      const d = f.days();
      const wanted: ReadonlyArray<readonly [Curve['kind'], string]> = second ? [['latest', ''], own ? ['own', own] : ['year', d.year]] : [['latest', ''], ['month', d.month], ['year', d.year], ['own', own]];
      return wanted.flatMap(([kind, day], i): Curve[] => {
        const c = kind === 'latest' ? r.curves[0] : day ? r.curves.find((x) => x.asked === day) : undefined;
        if (!c) return [];
        const when = kind === 'latest' ? t('yld.today') : kind === 'own' ? full(c.date) : t(`yld.${kind}`);
        const name = second ? (kind === 'latest' ? nameOf(f.code) : `${nameOf(f.code)}, ${kind === 'own' ? full(c.date) : t('yld.year.short')}`) : when;
        return [{ code: f.code, name, date: kind === 'own' ? '' : full(c.date), day: c.date, kind, values: second ? onTerms(all, r.terms, c.values) : c.values, color: COLOUR[second ? k : i], ...(second && i ? { dash: [6, 4] } : {}) }];
      });
    });
  };
  const visible = (): Rows & { x: Array<number | null>; y: Array<number | null> } => {
    const [p, q] = [first.spread, second?.spread ?? null];
    const s = together(p ?? { dates: [], a: [], b: [] }, q);
    const from = years === 0 ? '' : monthsBefore(s.dates.at(-1) ?? '1990-01-02', years * 12);
    const i = Math.max(0, s.dates.findIndex((d) => d >= from));
    const cut = <T>(l: T[]): T[] => l.slice(i);
    const [a, b, c, d] = [cut(s.a), cut(s.b), cut(s.c), cut(s.d)];
    const between = pair === BETWEEN;
    return { dates: cut(s.dates), a, b, c, d, x: a.map((v, k) => (between ? less(v, c[k]) : less(v, b[k]))), y: between ? [] : c.map((v, k) => less(v, d[k])) };
  };
  const sheet = (which: Which): Sheet => {
    const codes = first.code === 'US' && !second ? '' : `-${both().map((f) => f.code).join('-')}`;
    const text = (v: number | null): string => (v === null ? '' : String(v));
    if (which === 'spread') {
      const v = visible();
      const [a, b] = asked();
      if (pair === BETWEEN && second) return { name: `yields-10Y${codes}`, head: [t('yld.date'), ...both().map((f) => `${nameOf(f.code)} 10Y`), t('yld.less', { a: first.code, b: second.code })], rows: v.dates.map((d, i) => [d, text(v.a[i]), text(v.c[i]), text(v.x[i])]) };
      const of = (f: Feed): string[] => [a, b, t('yld.spread', { a, b })].map((x) => (second ? `${f.code} ${x}` : x));
      return { name: `spread-${a}-${b}${codes}`, head: [t('yld.date'), ...both().flatMap(of)], rows: v.dates.map((d, i) => [d, ...[v.a, v.b, v.x, ...(second ? [v.c, v.d, v.y] : [])].map((l) => text(l[i]))]) };
    }
    const list = named();
    return { name: `yields-${first.curves?.latest ?? ''}${codes}`, head: [...(second ? [t('yld.country')] : []), t('yld.date'), ...terms()], rows: list.map((c) => [...(second ? [c.code] : []), c.day, ...c.values.map(text)]) };
  };

  const say = (): void => {
    const said = both().flatMap((f) => {
      const error = f.failed.curve ?? f.failed.spread;
      if (error) return [t('yld.failed', { error })];
      if (f.curves?.state !== 'unavailable') return [];
      const source = t(`yld.from.${f.code}`);
      return [f.curves.latest ? t('yld.unavailable', { source, date: full(f.curves.latest) }) : t('yld.unavailable.empty', { source })];
    });
    const text = [...new Set(said)].join(' ');
    notice.hidden = text === '';
    setText(notice, text);
    const parts = both().map((f) => (f.curves?.latest ? t('yld.source', { source: t(`yld.from.${f.code}`), date: full(f.curves.latest) }) : f.curves?.more ? t('yld.reading', { name: nameOf(f.code) }) : f.curves || f.failed.curve ? '' : t('yld.loading')));
    status.plain(parts.filter(Boolean).join(' · '));
  };

  const drawCurve = (): void => {
    say();
    const list = named();
    const all = terms();
    clear.hidden = own === '';
    legend.replaceChildren(legendOf(list.filter((c) => !c.dash).map((c) => ({ label: c.date ? `${c.name} · ${c.date}` : c.name, color: c.color }))), ...(second && list.some((c) => c.dash) ? [h('span', { class: 'yld-muted' }, `- - - ${own ? full(own) : t('yld.year')}`)] : []));
    curvePlot.set({
      n: list.length > 0 ? all.length : 0,
      categories: true,
      // The latest lies on top.
      panes: [{ share: 1, format: (v) => `${v.toFixed(2)}%`, series: [...list].reverse().map((c) => ({ label: c.name, color: c.color, kind: 'line', dots: !c.dash, dash: c.dash, ...points(c.values) })) }],
      label: (i) => all[i],
      tip: (i) => ({ title: all[i], rows: list.filter((c) => !second || c.values[i] !== null).map((c) => ({ label: c.name, value: percent(c.values[i]), color: c.color })) }),
    });
    const [today, beside] = [list[0], list.find((c) => c.code !== first.code && c.kind === 'latest')];
    const [month, year] = (['month', 'year'] as const).map((k) => list.find((c) => c.kind === k && c.code === first.code));
    const row = (name: string, date: string, cells: string[], cls = '', color = ''): HTMLElement => h('tr', { class: cls }, h('th', { scope: 'row' }, color ? h('i', { class: 'st-dot', style: { background: `var(${color})` } }) : null, h('span', null, name), date ? h('small', null, date) : null), cells.map((x) => h('td', null, x)));
    const change = (name: string, of: Curve | undefined): HTMLElement | null => (of && today ? row(name, '', all.map((_, i) => signed(less(today.values[i], of.values[i]))), 'yld-diff') : null);
    const last = second ? [change(t('yld.less', { a: nameOf(first.code), b: nameOf(second.code) }), beside)] : [change(t('yld.change.month'), month), change(t('yld.change.year'), year)];
    table.replaceChildren(
      ...(today
        ? [
            h(
              'table',
              null,
              h('thead', null, h('tr', null, h('th', { scope: 'col' }, t('yld.term')), all.map((x) => h('th', { scope: 'col' }, x)))),
              h('tbody', null, list.map((c) => row(c.name, c.date, c.values.map((v) => (v === null ? '—' : v.toFixed(2))), '', c.color)), last),
            ),
          ]
        : []),
    );
    const monthAgo = first.curves?.curves.find((x) => x.asked === first.days().month);
    tiles.replaceChildren(
      ...(today && first.curves
        ? ['3M', '1Y', '2Y', '5Y', '10Y', '30Y']
            .filter((x) => first.curves?.terms.includes(x) && (first.code !== 'US' || (x !== '1Y' && x !== '5Y')))
            .slice(-4)
            .map((x) => {
              const i = all.indexOf(x);
              const v = today.values[i];
              const by = less(v, monthAgo?.values[first.curves?.terms.indexOf(x) ?? -1]);
              const small = second ? (beside && beside.values[i] !== null ? `${nameOf(second.code)} ${percent(beside.values[i])} (${signed(less(v, beside.values[i]))})` : '') : by === null ? '' : `${t('yld.change.month')} ${signed(by)}`;
              return h('div', { class: 'yld-tile', data: { term: x } }, h('span', null, second ? `${nameOf(first.code)} ${x}` : x), h('b', null, percent(v)), h('small', null, small));
            })
        : []),
    );
  };

  const drawSpread = (): void => {
    say();
    const can = possible();
    pairs.forEach((b, i) => {
      b.hidden = !can.includes(i);
      setText(b, i === BETWEEN && !second ? '' : pairName(i));
      press(b, i === pair);
    });
    spans.forEach((b, i) => {
      setText(b, rangeName(RANGES[i]));
      press(b, RANGES[i] === years);
    });
    const v = visible();
    const [a, b] = asked();
    const between = pair === BETWEEN && second !== null;
    const name = between ? t('yld.between', { term: '10Y', a: nameOf(first.code), b: nameOf(second?.code ?? '') }) : t('yld.spread', { a, b });
    const newest = (l: Array<number | null>): string => t('yld.points', { n: signed(l.filter((x) => x !== null).at(-1) ?? null) });
    const some = v.x.some((x) => x !== null);
    setText(now, !some ? '' : between || !second ? `${name}: ${newest(v.x)}` : `${name}: ${nameOf(first.code)} ${newest(v.x)}, ${nameOf(second.code)} ${newest(v.y)}`);
    const missing = both().reduce((n, f) => n + (f.spread?.missing ?? 0), 0);
    setText(reading, missing ? t('yld.missing', { n: missing }) : both().some((f) => !f.spread && !f.failed.spread) ? t('yld.loading') : '');
    const long = v.dates.length > 0 && Date.parse(v.dates.at(-1) as string) - Date.parse(v.dates[0]) > 4000 * DAY;
    const two = second !== null && !between;
    spreadPlot.set({
      n: v.dates.length,
      // Of two lines it could not be told whose shade it is.
      bands: second ? [] : below(v.x).map((x) => ({ from: Math.max(0, x.from - 0.5), to: Math.min(v.dates.length - 1, x.to + 0.5), color: '--down-soft' })),
      panes: [{ share: 1, level: 0, format: (x) => x.toFixed(2), series: [{ label: two ? nameOf(first.code) : name, color: COLOUR[0], kind: 'line', ...points(v.x) }, ...(two ? [{ label: nameOf(second?.code ?? ''), color: COLOUR[1], kind: 'line' as const, ...points(v.y) }] : [])] }],
      label: (i) => (long ? v.dates[i].slice(0, 4) : monthText(v.dates[i])),
      tip: (i) => ({
        title: full(v.dates[i]),
        rows: between
          ? [{ label: name, value: signed(v.x[i]), color: COLOUR[0] }, { label: `${nameOf(first.code)} 10Y`, value: percent(v.a[i]) }, { label: `${nameOf(second?.code ?? '')} 10Y`, value: percent(v.c[i]) }]
          : two
            ? [{ label: nameOf(first.code), value: signed(v.x[i]), color: COLOUR[0] }, { label: nameOf(second?.code ?? ''), value: signed(v.y[i]), color: COLOUR[1] }]
            : [{ label: name, value: signed(v.x[i]), color: COLOUR[0] }, { label: a, value: percent(v.a[i]) }, { label: b, value: percent(v.b[i]) }],
      }),
    });
    key.hidden = second !== null;
  };

  function setOwn(date: string): void {
    own = isDate(date) && date >= '1990-01-02' ? date : '';
    if (field.input.value !== own) field.input.value = own;
    drawCurve();
    both().forEach((f) => f.setDay(own));
  }
  const setPair = (i: number): void => {
    pair = possible().includes(i) ? i : 0;
    both().forEach((f) => f.setPair(asked()));
    drawSpread();
  };
  const drawChoice = (): void => {
    const v = yieldsOf.get();
    for (const b of countries.children as HTMLCollectionOf<HTMLElement>) {
      b.classList.toggle('active', b.dataset.country === v.country);
      b.setAttribute('aria-pressed', String(b.dataset.country === v.country));
    }
    other.replaceChildren(h('option', { value: '' }, t(v.with ? 'yld.with.none' : 'yld.with.add')), ...MARKETS.filter((c) => c !== v.country).map((c) => h('option', { value: c }, nameOf(c))));
    other.value = v.with;
    const links = both().map((f) => {
      const text = t(`yld.note.${f.code}`);
      const link = facts.get(f.code)?.link;
      return h('p', { class: 'yld-muted' }, `${text} `, link ? h('a', { href: link, target: '_blank', rel: 'noopener noreferrer' }, t(`yld.from.${f.code}`)) : '');
    });
    notes.replaceChildren(...links, h('p', { class: 'yld-muted' }, [second && t('yld.note.kinds'), t('yld.note.percent')].filter(Boolean).join(' ')));
  };
  /** Other countries were chosen, here or on another device. */
  const choose = (): void => {
    const v = yieldsOf.get();
    if (first.code === v.country && (second?.code ?? '') === v.with) return;
    const had = both();
    // A country that stays keeps what was read of it.
    const feed = (code: MarketCode): Feed => {
      const f = had.find((x) => x.code === code);
      if (f) return f;
      const fresh = new Feed(code, drawn);
      fresh.setDay(own);
      return fresh;
    };
    first = feed(v.country);
    second = hasYields(v.with) ? feed(v.with) : null;
    had.filter((f) => !both().includes(f)).forEach((f) => f.destroy());
    drawChoice();
    drawCurve();
    setPair(pair);
  };

  const key = h('p', { class: 'yld-muted yld-key' }, h('i'), t('yld.inverted'));
  const curveBox = h(
    'section',
    { class: 'yld-box', data: { chart: 'curve' }, 'aria-label': t('yld.curve') },
    h('div', { class: 'yld-head' }, h('h2', null, t('yld.curve')), legend, h('span', { class: 'spacer' }), h('label', { class: 'yld-own' }, t('yld.pick'), field.el), clear),
    curvePlot.el,
    table,
  );
  const spreadBox = h(
    'section',
    { class: 'yld-box', data: { chart: 'spread' }, 'aria-label': t('yld.spread.title') },
    h('div', { class: 'yld-head' }, h('h2', null, t('yld.spread.title')), now, reading, h('span', { class: 'spacer' }), h('div', { class: 'yld-chips' }, pairs), h('div', { class: 'yld-chips' }, spans)),
    spreadPlot.el,
    key,
  );
  menuTarget(spreadBox, () => ({ target: 'yields.chart', data: { which: 'spread' }, title: t('yld.spread.title') }));

  const off = [
    registerYieldsMenus({
      pair: () => pair,
      setPair,
      pairs: possible,
      pairName,
      years: () => years,
      setYears: (n) => {
        years = n;
        drawSpread();
      },
      rangeName,
      day: () => own,
      setDay: setOwn,
      sheet,
      image: (which) => (which === 'curve' ? curvePlot : spreadPlot).image(),
    }),
    yieldsOf.on(choose),
  ];

  const start = yieldsOf.get();
  if (hasYields(start.with)) second = new Feed(start.with, drawn);
  if (!possible().includes(pair)) pair = 0;
  field.input.value = own;
  drawChoice();
  drawCurve();
  drawSpread();
  const load = (): void => both().forEach((f) => {
    f.loadCurves();
    f.loadSpread();
  });
  both().forEach((f) => {
    f.setDay(own);
    f.setPair(asked());
  });
  // From which year on, and where it is written: the page works without knowing it.
  request<{ countries: Market[] }>('/api/yields/countries').then(
    (r) => {
      facts = new Map(r.countries.map((m) => [m.code, m]));
      drawChoice();
      drawSpread();
    },
    () => undefined,
  );
  const el = h('div', { class: 'mk-view yld' }, h('div', { class: 'mk-bar yld-bar' }, countries, other), notice, h('div', { class: 'yld-scroll', tabIndex: -1 }, tiles, curveBox, spreadBox, notes));
  menuTarget(el, () => ({ target: 'yields.chart', data: { which: 'curve' }, title: t('yld.curve') }));
  return {
    el,
    refresh: load,
    destroy: () => {
      left = { pair, years, own };
      off.forEach((f) => f());
      both().forEach((f) => f.destroy());
      curvePlot.destroy();
      spreadPlot.destroy();
    },
  };
}

const press = (b: HTMLElement, on: boolean): void => {
  b.classList.toggle('on', on);
  b.setAttribute('aria-pressed', String(on));
};

/** Only the values there are: a line goes on over a term that was not issued and over a holiday. */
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
