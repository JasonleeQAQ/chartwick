import { charts } from '../../chart/host';
import { commands } from '../../core/commands';
import { deepEqual } from '../../core/equal';
import { t } from '../../core/i18n';
import { said as inWords } from '../../core/said';
import { debounce, perFrame } from '../../core/scheduler';
import { catalog } from '../../indicators/catalog';
import { workspace } from '../../layout/workspace';
import { menuTarget } from '../../ui/contextmenu';
import { h, isPhone, setText } from '../../ui/dom';
import { icon } from '../../ui/icons';
import { PAGE } from './data';
import { rowCode } from './format';
import { rowLogo } from './logo';
import { Grid } from './grid';
import { dateAt, dateText } from '../calendar/week';
import type { View } from './page';
import { createScanBar, setupName, visibleColumns } from './scan-bar';
import './scan.css';
import { registerScan } from './scan-actions';
import './scan-messages';
import { asRow, choose, columnName, valueOf, valueText, type ScanLook, type ScannedRow, type ScanReply, type ScanRow } from './scan-model';
import { scanner, scanSetup } from './scan-state';
import type { StockReply, StockRow } from './types';

const FIRST = 244;
const FIRST_PHONE = 140;
const WIDTH = 92;
const widthsOf = (cols: readonly string[]): number[] => [isPhone() ? FIRST_PHONE : FIRST, ...cols.map(() => WIDTH)];
const template = (cols: readonly string[]): string => widthsOf(cols).map((w, i) => `minmax(${w}px, ${i === 0 ? 2 : 1}fr)`).join(' ');
const n = (v: number): string => v.toLocaleString('en-US');
/** Of a bar, stamped with the beginning of its day in UTC */
const dayText = (seconds: number): string => dateText(dateAt(seconds, 'UTC'));

/** What is wrong with a scan that has ended, or '' */
export function errorText(r: ScanReply): string {
  const vars = { done: n(r.done), total: n(r.total), detail: inWords(r.detail ?? '', r.detailZh) };
  if (r.state === 'cancelled') return t('scan.stopped', vars);
  if (!r.error) return r.state === 'failed' ? t('scan.error.other', vars) : '';
  const key = `scan.error.${r.error}`;
  return t(key) === key ? t('scan.error.other', { detail: vars.detail || r.error }) : t(key, vars);
}

/** The Pine screener: one indicator worked out for many stocks, and those whose values meet the conditions. */
export function createScan(): View {
  let look: ScanLook = scanSetup.look();
  let cols = visibleColumns();
  let rows: ScannedRow[] = [];
  /** A row of the table for each of the answer's, so that only new ones are drawn */
  const made = new WeakMap<ScanRow, ScannedRow>();
  const rowFor = (r: ScanRow): ScannedRow => {
    let row = made.get(r);
    if (!row) made.set(r, (row = asRow(r)));
    return row;
  };

  const headCell = (id: string, cls: string): HTMLElement => {
    const on = look.sort === id;
    const name = columnName(scanner.columns, id);
    const el = h(
      'div',
      { class: `mk-cell ${cls}`, role: 'columnheader', 'aria-sort': on ? (look.up ? 'ascending' : 'descending') : undefined, data: { col: id } },
      h('button', { type: 'button', class: `mk-sort${on ? ' on' : ''}`, tip: name, on: { click: () => commands.run('scan.sort', { column: id }) } }, h('span', { class: 'scan-head' }, name), on ? icon(look.up ? 'arrow-up' : 'arrow-down') : null),
    );
    menuTarget(el, () => ({ target: 'scan.header', data: { column: id }, title: name }));
    return el;
  };
  const head = (): HTMLElement => h('div', { class: 'mk-head', role: 'row', style: { gridTemplateColumns: template(cols) } }, headCell('symbol', 'mk-first'), cols.map((c) => headCell(c, 'num')));
  const cell = (c: string, r: ScanRow): HTMLElement => {
    const v = valueOf(scanner.columns, r, c);
    const tone = c === 'pct' && v ? (v > 0 ? ' up' : ' down') : v === null ? ' quoted' : '';
    return h('div', { class: `mk-cell num${tone}`, role: 'gridcell', data: { col: c } }, valueText(scanner.columns, scanner.reply ?? { precision: -1 }, c, v, scanner.of?.tf ?? '1D'));
  };
  const row = (r: StockRow): HTMLElement =>
    h(
      'div',
      { class: 'mk-row', role: 'row', data: { symbol: r.symbol }, style: { gridTemplateColumns: template(cols) } },
      h('div', { class: 'mk-cell mk-first', role: 'rowheader' }, rowLogo(r), h('span', { class: 'mk-code' }, rowCode(r)), h('span', { class: 'mk-name' }, r.name)),
      cols.map((c) => cell(c, (r as ScannedRow).scan)),
    );

  const follow = debounce((symbol: string) => commands.run('markets.show', { symbol }), 200);
  const grid = new Grid({
    load: (offset) => Promise.resolve({ rows: rows.slice(offset, offset + PAGE), total: rows.length, count: rows.length } as unknown as StockReply),
    head,
    row,
    place: () => JSON.stringify(['pine', scanSetup.get()]),
    width: () => widthsOf(cols).reduce((a, b) => a + b, 0),
    answered: () => undefined,
    failed: () => undefined,
    // A phone has no room for both: there a tap opens the chart.
    chosen: (r) => (isPhone() ? commands.run('markets.chart', { symbol: r.symbol }) : follow(r.symbol)),
    opened: (r) => {
      follow.cancel();
      commands.run('markets.chart', { symbol: r.symbol });
    },
  });
  menuTarget(grid.el, (p) => {
    const at = p.origin === 'keyboard' ? grid.focused() : p.el;
    const r = at && grid.rowOf(at);
    const several = r && grid.several(r.symbol);
    if (several) return { target: 'markets.stocks', ids: several, title: t('mkt.picked', { n: several.length }) };
    return r ? { target: 'markets.stock', ids: [r.symbol], data: { row: r, from: 'pine' }, title: `${rowCode(r)} · ${r.name}` } : null;
  });

  const bar = createScanBar();
  const meter = h('progress', { class: 'scan-meter' });
  const said = h('span', { class: 'scan-said', role: 'status' });
  const notice = h('div', { class: 'mk-notice', role: 'alert', hidden: true });
  const none = h('div', { class: 'mk-none', hidden: true });

  const drawState = (unknown: number): void => {
    const { reply: r, running, error } = scanner;
    const mine = scanner.current;
    meter.hidden = !running;
    const total = r?.total ?? 0;
    if (r && total > 0 && r.state === 'running') Object.assign(meter, { max: total, value: r.done });
    else meter.removeAttribute('value');
    const parts: string[] = [];
    if (running) {
      if (!r) parts.push(t('scan.starting'));
      else if (r.state === 'queued') parts.push(t('scan.queued'));
      else if (r.waits) parts.push(t('scan.waits'));
      else {
        parts.push(t('scan.progress', { done: n(r.done), total: n(total) }));
        const spent = Date.now() / 1000 - r.at;
        const left = Math.max(1, Math.ceil((spent / r.done) * (total - r.done)));
        if (r.done >= 20 && spent > 2) parts.push(left > 90 ? t('scan.left.min', { m: Math.round(left / 60) }) : t('scan.left', { s: left }));
      }
    }
    if (mine && r && scanner.rows.length > 0) {
      const all = scanner.rows.length;
      if (look.where.length > 0) parts.push(t('scan.count', { n: n(rows.length), all: n(all) }));
      else if (!running) parts.push(t('scan.count.all', { all: n(all) }));
      parts.push(t(`scan.day.${scanner.of?.tf ?? '1D'}`, { day: dayText(Math.max(...scanner.rows.map((x) => x.t))) }));
      if (unknown > 0) parts.push(t('scan.unknown', { n: n(unknown) }));
      if (r.noBars) parts.push(t('scan.noBars', { n: n(r.noBars) }));
    }
    setText(said, parts.join(' · '));
    const wrong = !mine
      ? []
      : [
          error ? t('scan.error.other', { detail: error.message }) : '',
          r && !running ? errorText(r) : '',
          r?.failed && r.error !== 'script' ? t('scan.failed', { n: n(r.failed), error: inWords(r.failedAs ?? '', r.failedAsZh) }) : '',
          ...(r?.notes ?? []).map((x) => t(`scan.note.${x}`)),
        ].filter(Boolean);
    notice.hidden = wrong.length === 0;
    setText(notice, wrong.join(' '));

    const { id } = scanSetup.get();
    // What there is to do while there is nothing to see
    const next = !id ? (['scan.intro', 'scan.choose', 'scan.choose'] as const) : !mine ? (['scan.bars', 'scan.run', 'scan.run'] as const) : !running && scanner.rows.length > 0 && rows.length === 0 ? (['scan.none', 'mkt.reset', 'scan.reset'] as const) : null;
    none.hidden = next === null;
    if (!next) return;
    const [text, label, command] = next;
    none.replaceChildren(h('p', { class: 'scan-about' }, t(text)), h('button', { type: 'button', class: `btn${id && mine ? '' : ' primary'}`, on: { click: () => commands.run(command) } }, t(label)));
  };

  let sorted: ScanLook | null = null;
  const draw = (): void => {
    const setup = scanSetup.get();
    // Other inputs or stocks: what is still being worked out is of no use.
    if (scanner.running && !scanner.current) scanner.stop();
    look = scanSetup.look();
    const mine = scanner.current;
    const got = choose(scanner.columns, mine ? scanner.rows : [], look);
    rows = got.rows.map(rowFor);
    const nextCols = visibleColumns();
    const others = !deepEqual(cols, nextCols);
    cols = nextCols;
    grid.el.hidden = !setup.id || !mine || (!scanner.running && scanner.rows.length === 0);
    if (others || !sorted || sorted.sort !== look.sort || sorted.up !== look.up) grid.redraw();
    if (sorted && !deepEqual(sorted.where, look.where)) grid.reset();
    else if (sorted && (sorted.sort !== look.sort || sorted.up !== look.up)) grid.reset();
    else grid.refresh();
    sorted = look;
    bar.draw();
    drawState(got.unknown);
  };
  const later = perFrame(draw);
  const off = [
    registerScan(),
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
  ];
  grid.mark(charts.active()?.symbol ?? '');
  void scanner.learn();
  void catalog.load().then(later, () => undefined);
  draw();
  return {
    el: h('div', { class: 'mk-view scan-view', 'aria-label': setupName() }, bar.el, h('div', { class: 'scan-state' }, meter, said), notice, h('div', { class: 'mk-table' }, grid.el, none)),
    refresh: () => commands.run('scan.run'),
    destroy: () => {
      off.forEach((f) => f());
      follow.cancel();
      later.cancel();
      grid.destroy();
    },
  };
}
