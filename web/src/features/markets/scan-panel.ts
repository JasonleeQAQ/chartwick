import { charts } from '../../chart/host';
import { commands } from '../../core/commands';
import { contextMenus } from '../../core/contextmenu';
import { deepEqual } from '../../core/equal';
import { t } from '../../core/i18n';
import { debounce, perFrame } from '../../core/scheduler';
import { catalog } from '../../indicators/catalog';
import { workspace } from '../../layout/workspace';
import type { PanelInstance } from '../../panels/registry';
import { menuTarget } from '../../ui/contextmenu';
import { h, isPhone, setText } from '../../ui/dom';
import { icon } from '../../ui/icons';
import { PAGE } from './data';
import './find-messages';
import { rowCode } from './format';
import { Grid } from './grid';
import { rowLogo } from './logo';
import './markets.css';
import './movers-messages';
import './movers.css';
import './page-messages';
import { errorText } from './scan';
import { registerScan } from './scan-actions';
import { createScanBar, setupName, visibleColumns } from './scan-bar';
import './scan-messages';
import { asRow, choose, columnName, conditionWords, sideColumns, valueOf, valueText, type ScanLook, type ScannedRow, type ScanRow } from './scan-model';
import './scan-panel.css';
import { scanner, scanSetup } from './scan-state';
import type { StockReply, StockRow } from './types';

const FIRST = 112;
const WIDTH = 78;
const n = (v: number): string => v.toLocaleString('en-US');

/** The result of the Pine screener beside the chart: a click or an arrow key shows the next one there. */
export function createScanPanel(host: HTMLElement): PanelInstance {
  let look = scanSetup.look();
  let cols: string[] = [];
  let rows: ScannedRow[] = [];
  let on = true;
  /** The bar is there until something is chosen, and when it is asked for. */
  let open = scanSetup.get().id === '';
  const made = new WeakMap<ScanRow, ScannedRow>();
  const rowFor = (r: ScanRow): ScannedRow => {
    const row = made.get(r) ?? asRow(r);
    made.set(r, row);
    return row;
  };
  const template = (): string => `minmax(${FIRST}px, 2fr) ${cols.map(() => `minmax(${WIDTH}px, 1fr)`).join(' ')}`;

  const headCell = (id: string, cls: string): HTMLElement => {
    const by = look.sort === id;
    const name = columnName(scanner.columns, id);
    const el = h(
      'div',
      { class: `mk-cell ${cls}`, role: 'columnheader', 'aria-sort': by ? (look.up ? 'ascending' : 'descending') : undefined, data: { col: id } },
      h('button', { type: 'button', class: `mk-sort${by ? ' on' : ''}`, tip: name, on: { click: () => commands.run('scan.sort', { column: id }) } }, h('span', { class: 'scan-head' }, name), by ? icon(look.up ? 'arrow-up' : 'arrow-down') : null),
    );
    menuTarget(el, () => ({ target: 'scan.header', data: { column: id }, title: name }));
    return el;
  };
  const cell = (c: string, r: ScanRow): HTMLElement => {
    const v = valueOf(scanner.columns, r, c);
    const tone = c === 'pct' && v ? (v > 0 ? ' up' : ' down') : v === null ? ' quoted' : '';
    return h('div', { class: `mk-cell num${tone}`, role: 'gridcell', data: { col: c } }, valueText(scanner.columns, scanner.reply ?? { precision: -1 }, c, v, scanner.of?.tf ?? '1D'));
  };

  const show = (symbol: string): void => commands.run('watchlist.open', { symbol });
  // Held down, an arrow key does not load every chart on the way.
  const follow = debounce(show, 150);
  const grid = new Grid({
    load: (offset) => Promise.resolve({ rows: rows.slice(offset, offset + PAGE), total: rows.length, count: rows.length } as unknown as StockReply),
    head: () => h('div', { class: 'mk-head', role: 'row', style: { gridTemplateColumns: template() } }, headCell('symbol', 'mk-first'), cols.map((c) => headCell(c, 'num'))),
    row: (r: StockRow) =>
      h(
        'div',
        { class: 'mk-row', role: 'row', data: { symbol: r.symbol }, style: { gridTemplateColumns: template() } },
        h('div', { class: 'mk-cell mk-first', role: 'rowheader', tip: r.name }, rowLogo(r), h('span', { class: 'mk-code' }, rowCode(r))),
        cols.map((c) => cell(c, (r as ScannedRow).scan)),
      ),
    width: () => FIRST + cols.length * WIDTH,
    answered: () => undefined,
    failed: () => undefined,
    chosen: (r) => (isPhone() ? show(r.symbol) : follow(r.symbol)),
    opened: (r) => {
      follow.cancel();
      show(r.symbol);
    },
  });
  menuTarget(grid.el, (p) => {
    const at = p.origin === 'keyboard' ? grid.focused() : p.el;
    const r = at && grid.rowOf(at);
    if (!r) return null;
    const several = grid.several(r.symbol);
    return several ? { target: 'scan.row', ids: several, title: t('mkt.picked', { n: several.length }) } : { target: 'scan.row', ids: [r.symbol], data: { row: r }, title: `${rowCode(r)} · ${r.name}` };
  });

  const off = [
    registerScan(),
    contextMenus.register('panel.tab', (x) => {
      const { running, rows: all } = scanner;
      const { id } = scanSetup.get();
      const items = x.ids?.[0] === 'scan' && [
        id !== '' && { command: 'scan.run', ...(running ? { label: 'scan.stop', icon: 'x' } : all.length > 0 ? { label: 'scan.again', icon: 'refresh' } : {}) },
        { command: 'scan.choose' },
        id !== '' && commands.enabled('scan.inputs') && { command: 'scan.inputs' },
        look.where.length > 0 && { command: 'scan.reset' },
        all.length > 0 && { command: 'scan.export' },
        { command: 'markets.pine', label: 'scan.large', icon: 'maximize' },
      ];
      return [{ id: 'own', order: 5, items: items || [] }];
    }),
  ];
  const bar = createScanBar(true);
  const tool = (image: string, tip: string, command: string, run: () => void): HTMLButtonElement => h('button', { type: 'button', class: 'icon-btn sm', tip: t(tip), 'aria-label': t(tip), data: { side: command }, on: { click: run } }, icon(image));
  const again = tool('refresh', 'scan.again', 'run', () => commands.run('scan.run'));
  const setup = tool('settings', 'scan.setup', 'setup', () => {
    open = !open;
    draw();
  });
  const large = tool('maximize', 'scan.large', 'large', () => commands.run('markets.pine'));
  const what = h('button', { type: 'button', class: 'scan-side-what', on: { click: () => setup.click() } });
  const said = h('div', { class: 'scan-side-said', role: 'status' });
  const meter = h('progress', { class: 'scan-meter', hidden: true });
  const notice = h('div', { class: 'mk-notice', role: 'alert', hidden: true });
  const none = h('div', { class: 'scan-side-none', hidden: true });

  const say = (): void => {
    const { reply: r, running, error, current } = scanner;
    const s = scanSetup.get();
    setText(what, s.id ? [setupName(), ...look.where.map((w) => `${columnName(scanner.columns, w.col)} ${conditionWords(scanner.columns, w, s.tf)}`)].join(' · ') : '');
    what.hidden = s.id === '' || open;
    const all = scanner.rows.length;
    const found = look.where.length > 0 ? t('scan.count', { n: n(rows.length), all: n(all) }) : t('scan.count.all', { all: n(all) });
    setText(said, running ? (r && r.total > 0 && r.state === 'running' ? t('scan.progress', { done: n(r.done), total: n(r.total) }) : t(r?.state === 'queued' ? 'scan.queued' : 'scan.starting')) : current && all > 0 ? found : '');
    meter.hidden = !running;
    if (r && r.total > 0 && r.state === 'running') Object.assign(meter, { max: r.total, value: r.done });
    else meter.removeAttribute('value');
    const wrong = !current ? '' : error ? t('scan.error.other', { detail: error.message }) : r && !running ? errorText(r) : '';
    notice.hidden = wrong === '';
    setText(notice, wrong);
    again.replaceChildren(icon(running ? 'x' : current && r ? 'refresh' : 'play'));
    const label = t(running ? 'scan.stop' : current && r ? 'scan.again' : 'scan.run');
    again.dataset.tip = label;
    again.setAttribute('aria-label', label);
    again.disabled = s.id === '';
    setup.setAttribute('aria-pressed', String(open));
    setup.classList.toggle('active', open);
    const next = !s.id ? (['scan.intro', 'scan.choose', 'scan.choose'] as const) : !current ? (['', 'scan.run', 'scan.run'] as const) : !running && all > 0 && rows.length === 0 ? (['scan.none', 'mkt.reset', 'scan.reset'] as const) : null;
    none.hidden = next === null;
    if (next) none.replaceChildren(...(next[0] ? [h('p', null, t(next[0]))] : []), h('button', { type: 'button', class: 'btn sm primary', on: { click: () => commands.run(next[2]) } }, t(next[1])));
  };
  let drawn: ScanLook | null = null;
  const draw = (): void => {
    if (!on) return;
    if (scanner.running && !scanner.current) scanner.stop();
    look = scanSetup.look();
    rows = choose(scanner.columns, scanner.current ? scanner.rows : [], look).rows.map(rowFor);
    const next = sideColumns(visibleColumns(), look);
    const others = !deepEqual(cols, next) || !drawn || drawn.sort !== look.sort || drawn.up !== look.up;
    cols = next;
    grid.el.hidden = rows.length === 0;
    if (others) grid.redraw();
    if (drawn && !deepEqual(drawn, look)) grid.reset();
    else grid.refresh();
    drawn = look;
    bar.el.hidden = !open;
    bar.draw();
    say();
  };
  const later = perFrame(draw);
  host.classList.add('scan-side');
  host.append(h('div', { class: 'panel-head' }, h('span', { class: 'panel-title' }, t('scan.title')), h('span', { class: 'spacer' }), said, again, setup, large), what, bar.el, meter, notice, grid.el, none);
  off.push(
    scanSetup.on(() => {
      void scanner.learn();
      later();
    }),
    scanner.events.on('changed', later),
    catalog.events.on('changed', () => {
      scanner.forget();
      void catalog.load().then(later, () => undefined);
    }),
    workspace.events.on('active', (c) => grid.mark(c?.symbol ?? '')),
  );
  grid.mark(charts.active()?.symbol ?? '');
  void scanner.learn();
  void catalog.load().then(later, () => undefined);
  draw();
  return {
    shown: (now) => {
      if (now === on) return;
      on = now;
      if (on) draw();
    },
    destroy: () => {
      off.forEach((f) => f());
      follow.cancel();
      later.cancel();
      grid.destroy();
    },
  };
}
