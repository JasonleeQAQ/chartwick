import type { ChartController } from '../../chart/controller';
import { charts } from '../../chart/host';
import { commands } from '../../core/commands';
import { Disposer } from '../../core/events';
import { t } from '../../core/i18n';
import { indicatorsOf } from '../../indicators/manager';
import { tableKey } from '../../indicators/draw/table';
import * as edits from '../../indicators/edits';
import { workspace } from '../../layout/workspace';
import type { PanelInstance } from '../../panels/registry';
import { parseColor, type Rgba } from '../../ui/color';
import { menuTarget } from '../../ui/contextmenu';
import { h } from '../../ui/dom';
import { icon } from '../../ui/icons';
import { createTabs } from '../../ui/tabs';
import { LogView } from '../pine/log-view';
import { type Sort } from './model';
import './output.css';
import './panel-messages';
import { outputsOf, picked, type Output, type OutputView } from './source';
import { TableView } from './table-view';
import { TilesView } from './tiles/view';

/** What a script has in the panel: made when it is first shown, gone with the script */
interface Room {
  log: LogView;
  tables: TableView[];
  sorts: Map<string, Sort | null>;
  tiles?: TilesView;
}

/** The tables and the logs of the scripts on the active chart, a tab for each script. */
export function createOutputPanel(host: HTMLElement): PanelInstance {
  const off = new Disposer();
  const rooms = new Map<string, Room>();
  let list: Output[] = [];
  let now: { c: ChartController; it: Output; view: OutputView } | null = null;
  let shown = true;

  const tabs = createTabs({ items: [], active: '', className: 'out-tabs', onSelect: (key) => now && picked.set(now.c.id, key) });
  let titles = '';
  const segments = (['tiles', 'table', 'log'] as const).map((id) => h('button', { type: 'button', class: 'segment', data: { view: id }, on: { click: () => now && picked.set(now.c.id, now.it.key, id) } }, t(`output.view.${id}`)));
  const views = h('div', { class: 'segments out-views', role: 'group' }, segments);
  const held = h('span', { class: 'out-held', role: 'status', hidden: true }, t('output.held'));
  const arg = (): object => ({ chart: now?.c, ids: now ? [now.it.key] : [], ...(now && { shown: rooms.get(roomKey(now.c, now.it.key))?.tables }) });
  const act = (id: string, icn: string, tip: string, more: object = {}): HTMLElement =>
    h('button', { type: 'button', class: 'icon-btn sm', tip: t(tip), data: { command: id }, on: { click: () => commands.run(id, { ...arg(), ...more }) } }, icon(icn));
  const tableTools = h('div', { class: 'out-tools' }, act('output.copy', 'copy', 'output.copy'), act('output.export', 'download', 'output.export'), act('output.place', 'chart', 'output.back', { to: 'chart' }), act('indicator.settings', 'settings', 'output.settings'));
  const tileTools = h('div', { class: 'out-tools' }, act('indicator.settings', 'settings', 'output.settings'));
  const tools = h('div', { class: 'out-side' });
  const head = h('div', { class: 'panel-head out-head' }, tabs.el, views, h('span', { class: 'spacer' }), held, tools);
  const body = h('div', { class: 'out-body' });
  host.classList.add('out');
  host.append(head, body);
  menuTarget(tabs.el, (p) => {
    const key = p.el.closest<HTMLElement>('[data-tab]')?.dataset.tab;
    const it = list.find((x) => x.key === key);
    return it && now ? { target: 'script.tab', chart: now.c, ids: [it.key], title: it.title } : null;
  });
  // Around the tables, and beside the tabs: the script that is shown
  for (const el of [body, head]) menuTarget(el, () => now && { target: 'script.tab', chart: now.c, ids: [now.it.key], title: now.it.title });

  const roomKey = (c: ChartController, key: string): string => `${c.id}/${key}`;
  const room = (c: ChartController, key: string): Room => {
    const id = roomKey(c, key);
    let r = rooms.get(id);
    if (!r) rooms.set(id, (r = { log: new LogView({ goTo: (line) => commands.run('output.source', { chart: c, ids: [key], line }) }), tables: [], sorts: new Map() }));
    return r;
  };

  /** What everything here stands on */
  const paper = (): Rgba => parseColor(getComputedStyle(host.closest('.dock') ?? host).backgroundColor) ?? { r: 22, g: 26, b: 37, a: 1 };

  const drawTabs = (): void => {
    const names = list.map((o, i) => {
      const same = list.filter((x) => x.title === o.title);
      return { id: o.key, title: same.length > 1 ? `${o.title} (${same.findIndex((x) => x === list[i]) + 1})` : o.title };
    });
    const next = JSON.stringify(names);
    if (next !== titles) tabs.setItems(names);
    titles = next;
    if (now && tabs.active() !== now.it.key) tabs.select(now.it.key);
  };

  const drawTiles = (c: ChartController, it: Output): void => {
    const r = room(c, it.key);
    r.tiles ??= new TilesView(c, it);
    show(r.tiles.el);
    r.tiles.update(it.tiles, paper());
  };

  const drawTables = (c: ChartController, it: Output): void => {
    const r = room(c, it.key);
    const panel = paper();
    const keys = it.tables.map(tableKey);
    if (keys.join() !== r.tables.map((v) => v.key).join()) {
      r.tables = keys.map(
        (k) => r.tables.find((v) => v.key === k) ?? new TableView(k, c, it, r.sorts.get(k) ?? null, (s) => void r.sorts.set(k, s)),
      );
    }
    it.tables.forEach((x, i) => {
      r.tables[i].setCaption(keys.length > 1 ? t(`output.at.${x.position}`) : '');
      r.tables[i].update(x, panel);
    });
    show(...r.tables.map((v) => v.el));
  };

  /** Puts something into the body, unless it is there: moved elements forget how far they were scrolled. */
  const show = (...els: HTMLElement[]): void => {
    if (els.length !== body.children.length || els.some((el, i) => body.children[i] !== el)) body.replaceChildren(...els);
  };

  /** What to do about tables that are somewhere else. It is made anew only when it says something new, so that it can be clicked while prices move. */
  let offer = { says: '', el: h('div') };
  const showOffer = (c: ChartController | null, of: Output[], lead: boolean): void => {
    const says = JSON.stringify([c?.id, lead, of.map((o) => [o.key, o.title, o.place])]);
    if (says !== offer.says) {
      const buttons = of.map((o) =>
        h('button', { type: 'button', class: 'btn', data: { offer: o.key }, on: { click: () => commands.run('output.place', { chart: c, ids: [o.key], to: 'below' }) } }, t(o.place === 'hidden' ? 'output.offer.hidden' : 'output.offer', { name: o.title })),
      );
      offer = { says, el: h('div', { class: 'empty out-empty' }, lead ? h('p', null, t('output.none')) : null, buttons) };
    }
    show(offer.el);
  };

  /** Working out a large table with every price must leave time for the chart. */
  let rest = 0;
  let timer = 0;
  let frame = 0;
  const draw = (): void => {
    window.clearTimeout(timer);
    cancelAnimationFrame(frame);
    timer = frame = 0;
    if (!shown) return;
    const c = charts.active();
    const here = now ? rooms.get(roomKey(now.c, now.it.key)) : undefined;
    const marked = now?.view === 'tiles' ? Boolean(here?.tiles?.marked) : now?.view === 'table' && Boolean(here?.tables.some((v) => v.marked));
    const wanted = c && picked.key(c.id);
    // Text that is marked holds the values, but not the user's own changes.
    const m = indicatorsOf(c);
    const same = now !== null && now.c === c && (!wanted || wanted === now.it.key) && (picked.view(now.c.id, now.it.key) ?? now.view) === now.view && (now.view !== 'table' || (m !== undefined && edits.tablesAt(m, now.it.key) === 'below'));
    held.hidden = !(same && marked);
    if (!held.hidden) return;

    const start = performance.now();
    const written = outputsOf(c);
    list = written.filter((o) => o.tiles.length > 0 || o.tables.length > 0 || o.place === 'below' || o.logs.length > 0);
    const it = list.find((o) => o.key === wanted) ?? list[0];
    head.hidden = !it;
    if (!c || !it) {
      now = null;
      drawTabs();
      return showOffer(c, written, true);
    }
    const [hasTiles, hasTable, hasLog] = [it.tiles.length > 0, it.place === 'below', it.logs.length > 0];
    // Who takes the table away while looking at it is offered to have it back.
    const asked = picked.view(c.id, it.key) ?? (now?.c === c && now.it.key === it.key && now.view === 'table' ? 'table' : undefined);
    const view: OutputView = asked === 'log' && hasLog ? 'log' : hasTiles && !(asked === 'table' && it.place) ? 'tiles' : hasTable || (it.place && asked === 'table') ? 'table' : 'log';
    now = { c, it, view };
    drawTabs();
    const sides = { tiles: hasTiles, table: it.place !== null, log: hasLog };
    views.hidden = Object.values(sides).filter(Boolean).length < 2;
    for (const s of segments) {
      const on = s.dataset.view === view;
      s.hidden = !sides[s.dataset.view as OutputView];
      s.classList.toggle('active', on);
      s.setAttribute('aria-pressed', String(on));
    }
    const r = room(c, it.key);
    const side = view === 'log' ? r.log.tools : view === 'tiles' ? tileTools : tableTools;
    if (view === 'table' && !hasTable) tools.replaceChildren();
    else if (side.parentElement !== tools) tools.replaceChildren(side);
    if (view === 'table' && !hasTable) showOffer(c, [it], false);
    else if (view === 'table') drawTables(c, it);
    else if (view === 'tiles') drawTiles(c, it);
    else {
      show(r.log.el);
      r.log.set(it.logs);
      r.log.draw();
    }
    // With the time the browser takes to lay it out, which it would need anyway.
    void body.offsetHeight;
    rest = Math.min(1000, 4 * (performance.now() - start));
  };
  /** One drawing for all that happens within a frame; after a long one a pause */
  const drawSoon = (): void => {
    if (!shown || timer || frame) return;
    const go = (): void => void (frame = requestAnimationFrame(draw));
    if (rest > 30) timer = window.setTimeout(() => ((timer = 0), go()), rest);
    else go();
  };

  let watched = new Disposer();
  const watch = (): void => {
    watched.dispose();
    watched = new Disposer();
    const c = charts.active();
    const m = indicatorsOf(c);
    if (c && m) {
      watched.add(
        m.events.on('changed', () => {
          for (const k of rooms.keys()) if (k.startsWith(`${c.id}/`) && !m.get(k.slice(c.id.length + 1))) {
            rooms.get(k)?.tiles?.destroy();
            rooms.delete(k);
          }
          drawSoon();
        }),
        m.events.on('updated', (key) => key === now?.it.key && drawSoon()),
        c.events.on('theme', drawSoon),
        c.events.on('settings', drawSoon),
      );
    }
    drawSoon();
  };
  off.add(workspace.events.on('active', watch), picked.events.on('changed', draw), () => watched.dispose());
  off.listen(document, 'selectionchange', () => {
    if (!held.hidden) drawSoon();
  });
  watch();
  draw();
  return {
    shown: (on) => {
      shown = on;
      if (on) draw();
    },
    destroy: () => {
      shown = false;
      window.clearTimeout(timer);
      cancelAnimationFrame(frame);
      rooms.forEach((r) => r.tiles?.destroy());
      off.dispose();
    },
  };
}
