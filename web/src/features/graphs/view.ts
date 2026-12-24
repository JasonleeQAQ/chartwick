import { charts } from '../../chart/host';
import { commands, type Command } from '../../core/commands';
import { contextMenus, type ContextEntry } from '../../core/contextmenu';
import { shortSymbol } from '../../core/format';
import { t } from '../../core/i18n';
import '../../indicators/figure-messages';
import { FIGURES, figureOf, type FigureGroup } from '../../indicators/figures';
import { plotsOf } from '../../panels/details/plots';
import { addToMenu } from '../../panels/watchlist/menus';
import { writeText } from '../../ui/clipboard';
import { menuTarget } from '../../ui/contextmenu';
import { h, setText } from '../../ui/dom';
import { saveFile } from '../../ui/download';
import { icon } from '../../ui/icons';
import { compactItems, commandItem, openMenu, type MenuItem } from '../../ui/menu';
import { toast } from '../../ui/toast';
import type { View } from '../markets/page';
import type { Status } from '../markets/status';
import { toCsv, toTabs } from '../paper/csv';
import { createPlot } from '../strategy/plot';
import { onNews, refresh, source } from './data';
import './graphs.css';
import { byFigure, colorOf, DASHES, lookOf, nameOf, titleOf } from './look';
import { beginOf, FILED, gather, summary, type Lack, type Line } from './model';
import './page-messages';
import { captioned, pictureOf } from './picture';
import { sample } from './sample';
import { graphs, MOST, PERIODS, PRICE, SCALES, withEntry, YEARS, type Entry, type GraphView } from './state';
import { table, type GraphItem } from './table';

const GROUPS: readonly FigureGroup[] = ['income', 'balance', 'cash', 'ratios', 'price'];
const without = (list: Entry[], id: string): Entry[] => list.filter((e) => e.id !== id);
const press = (b: HTMLElement, on: boolean): void => {
  b.classList.toggle('on', on);
  b.setAttribute('aria-pressed', String(on));
};

/** Figures of the reports of up to nine companies in one picture. */
export function createGraphs(status: Status): View {
  graphs.suggest(charts.active()?.symbol);
  let lines: Line[] = [];
  let begin = 0;
  let frame = 0;

  const now = (): number => Date.now();
  const plot = createPlot({ label: t('gr.picture') });
  const companies = h('div', { class: 'gr-chips', role: 'group', 'aria-label': t('gr.companies') });
  const figures = h('div', { class: 'gr-chips', role: 'group', 'aria-label': t('gr.figures') });
  const notes = h('div', { class: 'gr-notes', role: 'status' });
  const empty = h('p', { class: 'gr-empty', hidden: true });
  const sheet = h('div');
  const hint = h('p', { class: 'gr-muted' });
  const box = h('section', { class: 'gr-box', 'aria-label': t('gr.picture') }, plot.el, empty);

  const choice = <T extends string | number>(name: string, command: string, all: readonly T[]) => {
    const list = all.map((x) => {
      const tip = name === 'scale' || x === 'months12' ? t(`gr.${name}.${x}.tip`) : undefined;
      return h('button', { type: 'button', class: 'mk-pill', ...(tip ? { tip } : {}), data: { [name]: String(x) }, on: { click: () => commands.run(command, x) } }, t(`gr.${name}.${x}`));
    });
    return { el: h('div', { class: 'gr-choice', role: 'group', 'aria-label': t(`gr.${name}`) }, list), set: (x: T) => list.forEach((b) => press(b, b.dataset[name] === String(x))) };
  };
  const periods = choice('period', 'graphs.period', PERIODS);
  const spans = choice<number>('years', 'graphs.years', YEARS);
  const scales = choice('scale', 'graphs.scale', SCALES);
  const apart = h('button', { type: 'button', class: 'mk-pill', data: { act: 'apart' }, on: { click: () => commands.run('graphs.apart') } }, t('gr.apart'));
  const price = h('button', { type: 'button', class: 'mk-pill', tip: t('gr.price.tip'), data: { act: 'price' }, on: { click: () => commands.run('graphs.price') } }, t('gr.price'));

  const chip = (e: Entry, name: string, look: { color: string; dash: readonly number[] }, item: GraphItem): HTMLElement => {
    const el = h(
      'span',
      { class: 'mk-pill gr-chip', data: item.symbol ? { symbol: e.id } : { figure: e.id } },
      sample(look),
      h('span', { class: 'mk-pill-text' }, name),
      h('button', { type: 'button', class: 'mk-pill-x', 'aria-label': t('gr.remove', { name }), on: { click: () => commands.run('graphs.remove', item) } }, icon('x')),
    );
    menuTarget(el, () => ({ target: 'graphs.item', title: name, data: item }));
    return el;
  };
  const adder = (act: string, label: string, full: boolean, run: (el: HTMLElement) => void): HTMLElement => {
    const el: HTMLButtonElement = h('button', { type: 'button', class: 'mk-pill', disabled: full, data: { act }, on: { click: () => run(el) } }, icon('plus'), t(label));
    return el;
  };
  const figureMenu = (el: HTMLElement): void => {
    const items = GROUPS.map((group): MenuItem => ({
      label: `fin.group.${group}`,
      submenu: () => compactItems(FIGURES.filter((f) => f.group === group).map((f) => commandItem('graphs.figure', { arg: f.id, label: nameOf(f.id), icon: '', keepOpen: true, now: () => graphs.get().figures.some((e) => e.id === f.id) }))),
    }));
    openMenu(el, items, { sheet: true, title: t('gr.figures') });
  };

  const say = (l: Lack): string => t(`gr.lack.${l.why}`, { symbol: shortSymbol(l.symbol), figures: (l.figures ?? []).map(nameOf).join(', ') });
  const shown = (v: GraphView): Line[] => lines.filter((l) => !v.hidden.includes(l.key));

  const draw = (): void => {
    frame = 0;
    const v = graphs.get();
    const got = gather(v, source);
    lines = got.lines;
    begin = beginOf(lines, v.years, now());
    const visible = shown(v);
    const p = pictureOf(v, visible, begin, now());

    companies.replaceChildren(...v.symbols.map((e) => chip(e, shortSymbol(e.id), { color: byFigure(v) ? '--text-muted' : colorOf(e.slot), dash: [] }, { symbol: e.id })), adder('company', 'gr.company.add', v.symbols.length >= MOST, () => commands.run('graphs.company')));
    // With a colour for each company the figures are told apart by their strokes, in one picture only.
    const own = (e: Entry): { color: string; dash: readonly number[] } => (byFigure(v) ? { color: colorOf(e.slot), dash: [] } : { color: '--text-muted', dash: v.apart ? [] : DASHES[e.slot] });
    figures.replaceChildren(...v.figures.map((e) => chip(e, nameOf(e.id), own(e), { figure: e.id })), adder('figure', 'gr.figure.add', v.figures.length >= MOST, figureMenu));
    periods.set(v.period);
    spans.set(v.years);
    scales.set(v.scale);
    press(apart, v.apart);
    press(price, v.price);

    const names = p.bad.map(titleOf).join(', ');
    const trouble = [...got.lacks.map(say), names && t(v.scale === 'log' ? 'gr.lack.log' : 'gr.lack.base', { names })].filter((x): x is string => Boolean(x));
    notes.replaceChildren(...trouble.map((x) => h('p', null, x)));
    const waits = got.lacks.some((l) => l.why === 'wait');
    const why = v.symbols.length === 0 ? 'symbols' : v.figures.length === 0 && !v.price ? 'figures' : waits && lines.length === 0 ? '' : lines.length > 0 && visible.length === 0 ? 'hidden' : p.data.n === 0 ? 'range' : '';
    empty.hidden = why === '';
    setText(empty, why && t(`gr.empty.${why}`));
    plot.el.hidden = why !== '';
    plot.el.style.height = `${p.panes <= 1 ? 380 : p.panes === 2 ? 480 : p.panes * 190}px`;
    plot.set(p.data);
    sheet.replaceChildren(...(lines.length ? [table(v, lines.map((line) => ({ line, sum: summary(line, begin) })))] : []));
    const many = !byFigure(v) && !v.apart;
    const ratios = v.figures.some((e) => figureOf(e.id)?.group === 'price');
    setText(hint, [many && v.figures.length > 1 && t(v.figures.length > 4 ? 'gr.dashes.many' : 'gr.dashes'), ratios && t('gr.ratio.note')].filter(Boolean).join(' '));
    status.plain(lines.some((l) => l.reported) ? t('gr.source') : '');
  };
  /** Answers come in groups; one picture for all of them is enough. */
  const soon = (): void => {
    if (!frame) frame = requestAnimationFrame(draw);
  };

  const values = (): { head: string[]; rows: string[][] } => {
    const list = shown(graphs.get()).map((l) => ({ l, by: new Map(l.points.filter((p) => p.at >= begin && p.value !== null).map((p) => [p.day, p.value as number])) }));
    const days = [...new Set(list.flatMap((x) => [...x.by.keys()]))].sort();
    return { head: [t('gr.date'), ...list.map(({ l }) => `${titleOf(l)}${l.kind === 'money' || l.kind === 'share' ? ` (${l.currency})` : l.kind === 'percent' ? ' (%)' : ''}`)], rows: days.map((d) => [d, ...list.map((x) => String(x.by.get(d) ?? ''))]) };
  };
  const has = (): boolean => shown(graphs.get()).length > 0;
  const fileName = (): string => `fundamentals-${graphs.get().symbols.map((e) => shortSymbol(e.id)).join('-')}`.slice(0, 80);
  const image = async (): Promise<void> => {
    const v = graphs.get();
    const out = captioned(plot.image(), {
      title: `${v.symbols.map((e) => shortSymbol(e.id)).join(', ')} · ${t(`gr.period.${v.period}`)}`,
      note: `${t('gr.source')} · ${t(`gr.scale.${v.scale}`)}`,
      items: shown(v).map((l) => ({ text: titleOf(l), ...lookOf(v, l) })),
      css: getComputedStyle(plot.el),
    });
    const blob = await new Promise<Blob | null>((ok) => out.toBlob(ok, 'image/png'));
    if (blob) saveFile(`${fileName()}.png`, blob);
  };
  const toggle = (list: Entry[], id: string): Entry[] => (list.some((e) => e.id === id) ? without(list, id) : withEntry(list, id));

  const hidden = { category: 'view', hidden: true } as const;
  const item = (raw: unknown): GraphItem => (raw ?? {}) as GraphItem;
  const list: Command[] = [
    { ...hidden, id: 'graphs.period', title: 'gr.period', checked: (raw) => graphs.get().period === raw, run: (raw) => graphs.set({ period: PERIODS.find((p) => p === raw) }) },
    { ...hidden, id: 'graphs.years', title: 'gr.years', checked: (raw) => graphs.get().years === raw, run: (raw) => graphs.set({ years: Number(raw) }) },
    { ...hidden, id: 'graphs.scale', title: 'gr.scale', checked: (raw) => graphs.get().scale === raw, run: (raw) => graphs.set({ scale: SCALES.find((s) => s === raw) }) },
    { ...hidden, id: 'graphs.apart', title: 'gr.apart', checked: () => graphs.get().apart, run: () => graphs.set({ apart: !graphs.get().apart }) },
    { ...hidden, id: 'graphs.price', title: 'gr.price', checked: () => graphs.get().price, run: () => graphs.set({ price: !graphs.get().price }) },
    { ...hidden, id: 'graphs.company', title: 'gr.company.add', icon: 'plus', when: () => graphs.get().symbols.length < MOST, run: () => commands.run('symbol.search', { onPick: (symbol: string) => graphs.set({ symbols: withEntry(graphs.get().symbols, symbol) }) }) },
    { ...hidden, id: 'graphs.figure', title: 'gr.figure.add', checked: (raw) => graphs.get().figures.some((e) => e.id === raw), run: (raw) => {
      const old = graphs.get().figures;
      const next = toggle(old, String(raw));
      if (next === old) toast({ title: t('gr.full.figures', { n: MOST }), timeout: 3000 });
      else graphs.set({ figures: next });
    } },
    { ...hidden, id: 'graphs.remove', title: 'gr.remove', icon: 'x', run: (raw) => {
      const { symbol, figure } = item(raw);
      const v = graphs.get();
      if (figure === PRICE) graphs.set({ price: false });
      else graphs.set({ symbols: symbol ? without(v.symbols, symbol) : v.symbols, figures: figure ? without(v.figures, figure) : v.figures });
    } },
    { ...hidden, id: 'graphs.only', title: 'gr.only', icon: 'eye', run: (raw) => {
      const { symbol, figure } = item(raw);
      const v = graphs.get();
      if (figure === PRICE) graphs.set({ figures: [], price: true });
      else graphs.set({ ...(symbol ? { symbols: v.symbols.filter((e) => e.id === symbol) } : {}), ...(figure ? { figures: v.figures.filter((e) => e.id === figure), price: false } : {}) });
    } },
    { ...hidden, id: 'graphs.line', title: 'gr.hide', checked: (raw) => !graphs.get().hidden.includes(String(raw)), run: (raw) => {
      const key = String(raw);
      const old = graphs.get().hidden;
      graphs.set({ hidden: old.includes(key) ? old.filter((x) => x !== key) : [...old, key] });
    } },
    { ...hidden, id: 'graphs.showAll', title: 'gr.showAll', icon: 'eye', when: () => graphs.get().hidden.length > 0, run: () => graphs.set({ hidden: [] }) },
    { ...hidden, id: 'graphs.clear', title: 'gr.clear', icon: 'trash', when: () => graphs.get().symbols.length + graphs.get().figures.length > 0, run: () => {
      const { symbols, figures: figs, hidden: off } = graphs.get();
      graphs.set({ symbols: [], figures: [] });
      toast({ title: t('gr.clear'), action: { label: t('cmd.undo'), run: () => graphs.set({ symbols, figures: figs, hidden: off }) }, timeout: 6000 });
    } },
    { ...hidden, id: 'graphs.copy', title: 'gr.copy', icon: 'copy', when: has, run: async (raw) => {
      const v = values();
      await writeText(typeof raw === 'string' ? raw : [v.head, ...v.rows].map(toTabs).join('\n'));
      toast({ title: t('gr.copied'), timeout: 2000 });
    } },
    { ...hidden, id: 'graphs.export', title: 'gr.export', icon: 'download', when: has, run: () => {
      const v = values();
      saveFile(`${fileName()}.csv`, new Blob([toCsv(v.head, v.rows)], { type: 'text/csv;charset=utf-8' }));
    } },
    { ...hidden, id: 'graphs.image', title: 'gr.image', icon: 'camera', when: has, run: image },
  ];
  const submenu = (name: string, command: string, all: ReadonlyArray<string | number>): ContextEntry => ({ label: `gr.${name}`, submenu: all.map((x) => ({ command, arg: x, label: `gr.${name}.${x}`, variant: true })) });
  const off = [
    commands.register(list),
    contextMenus.register('graphs.chart', () => [
      { id: 'look', order: 20, items: [submenu('period', 'graphs.period', PERIODS), submenu('years', 'graphs.years', YEARS), submenu('scale', 'graphs.scale', SCALES), { command: 'graphs.apart', toggle: true }, { command: 'graphs.price', toggle: true }, { command: 'graphs.showAll' }] },
      { id: 'edit', order: 50, items: [{ command: 'graphs.company', label: 'gr.company.add' }, { command: 'graphs.copy' }] },
      { id: 'file', order: 80, items: [{ command: 'graphs.export' }, { command: 'graphs.image' }, { command: 'markets.refresh' }] },
      { id: 'remove', order: 90, items: [{ command: 'graphs.clear', danger: true }] },
    ]),
    contextMenus.register('graphs.item', (x) => {
      const { symbol, figure, value } = x.data as GraphItem;
      const v = graphs.get();
      const a = { symbol };
      const drop = (of: GraphItem, name: string): ContextEntry => ({ command: 'graphs.remove', arg: of, label: 'gr.remove', vars: { name }, danger: true });
      const only = (of: GraphItem, name: string): ContextEntry => ({ command: 'graphs.only', arg: of, label: 'gr.only', vars: { name } });
      const on = symbol && figure && figure !== PRICE ? plotsOf(FILED[v.period], figure) : [];
      return [
        { id: 'open', order: 10, items: symbol ? [{ command: 'markets.chart', arg: a }, { command: 'symbol.openTab', arg: a }, { command: 'symbol.info', arg: a }, ...on.map((plotted) => ({ command: 'details.plot', arg: { symbol, plot: plotted }, label: 'det.plot', vars: { name: plotted.name } }))] : [] },
        { id: 'place', order: 40, items: symbol ? [addToMenu([symbol])] : [] },
        { id: 'edit', order: 50, items: [value !== undefined && { command: 'graphs.copy', arg: value, label: 'gr.copyValue', vars: { value } }] },
        { id: 'look', order: 60, items: [symbol && figure ? { command: 'graphs.line', arg: `${symbol}|${figure}`, toggle: true } : false, symbol && v.symbols.length > 1 && only({ symbol }, shortSymbol(symbol)), figure && v.figures.length > 1 && only({ figure }, nameOf(figure))].filter((e): e is ContextEntry => Boolean(e)) },
        { id: 'remove', order: 90, items: [symbol && drop({ symbol }, shortSymbol(symbol)), figure && drop({ figure }, nameOf(figure))].filter((e): e is ContextEntry => Boolean(e)) },
      ];
    }),
    graphs.on(draw),
    onNews((symbol) => graphs.get().symbols.some((e) => e.id === symbol) && soon()),
  ];
  // What was refused is asked for again, and a new report shows by itself.
  const timer = window.setInterval(() => !document.hidden && soon(), 61_000);
  draw();

  const el = h('div', { class: 'mk-view gr' }, h('div', { class: 'gr-top' }, companies, figures, h('div', { class: 'gr-tools' }, periods.el, spans.el, scales.el, h('div', { class: 'gr-choice' }, apart, price))), h('div', { class: 'gr-scroll', tabIndex: -1 }, notes, box, hint, sheet));
  menuTarget(el, () => ({ target: 'graphs.chart', title: t('mkt.graphs') }));
  return {
    el,
    refresh: () => {
      refresh(graphs.get().symbols.map((e) => e.id));
      soon();
    },
    destroy: () => {
      window.clearInterval(timer);
      cancelAnimationFrame(frame);
      off.forEach((f) => f());
      plot.destroy();
    },
  };
}
