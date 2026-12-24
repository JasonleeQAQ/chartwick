import { charts } from '../../chart/host';
import { commands } from '../../core/commands';
import { contextMenus, type MenuProvider } from '../../core/contextmenu';
import { t } from '../../core/i18n';
import { prefs } from '../../core/store';
import { workspace } from '../../layout/workspace';
import { isAbort } from '../../net/api';
import type { PanelInstance } from '../../panels/registry';
import { HOT, HOT_MARKETS, hotId } from '../../panels/watchlist/hot';
import { menuTarget } from '../../ui/contextmenu';
import { h } from '../../ui/dom';
import { icon } from '../../ui/icons';
import { hasChart } from './coins';
import { askLists } from './data';
import { numberText, rowCode } from './format';
import './hot-panel.css';
import './hot-messages';
import { rowLogo } from './logo';
import { symbolSections } from './symbol-menu';
import type { ListsReply, StockRow } from './types';

type HotMarket = (typeof HOT_MARKETS)[number];
/** What is open, on every device; the first three lists until something else is chosen */
interface HotView {
  market: HotMarket;
  open: string[];
}
export function readHotView(raw: unknown): HotView {
  const o = (raw ?? {}) as Partial<Record<keyof HotView, unknown>>;
  return { market: HOT_MARKETS.find((m) => m === o.market) ?? 'stocks', open: Array.isArray(o.open) ? o.open.filter((x): x is string => typeof x === 'string').slice(0, 40) : ['gainers', 'losers', 'active'] };
}
const view = {
  get: (): HotView => readHotView(prefs.get<unknown>('panel.hot', undefined)),
  set: (part: Partial<HotView>): void => prefs.set('panel.hot', { ...view.get(), ...part }),
};

const LENGTH = 10;
/** Asked for: some have no chart here and are left out. */
const ASKED = 50;
const MINUTE = 60_000;
/** While the server reads its table */
const SOON = 5_000;
/** The ends of the table of coins are of ones hardly anybody trades. */
const LEAST: Partial<Record<HotMarket, string>> = { coins: '&f=cap:1e8:' };

/** The codes of these exchanges are numbers. */
const named = (symbol: string): boolean => /^(HKEX|SSE|SZSE|TSE):/.test(symbol);

const rowMenu: MenuProvider = (x) => {
  const { symbol, price } = x.data as StockRow;
  return symbolSections(symbol, price);
};

/** The movers beside the chart: a click on a row shows it there. */
export function createHotPanel(host: HTMLElement): PanelInstance {
  const list = h('div', { class: 'hot-list' });
  const choice = h('div', { class: 'hot-markets hot-bar', role: 'group', 'aria-label': t('hot.market') });
  let last: { market: HotMarket; reply: ListsReply } | null = null;
  let failed = '';
  let asking: AbortController | null = null;
  let timer = 0;
  let on = true;

  const row = (r: StockRow): HTMLElement => {
    const tone = r.pct ? (r.pct > 0 ? ' up' : ' down') : '';
    const el = h(
      'button',
      { type: 'button', class: `hot-row${r.symbol === charts.active()?.symbol ? ' current' : ''}`, tip: r.name, data: { symbol: r.symbol }, on: { click: () => commands.run('watchlist.open', { symbol: r.symbol }) } },
      rowLogo(r),
      h('span', { class: 'hot-code' }, rowCode(r), named(r.symbol) && h('span', { class: 'hot-name' }, r.name)),
      h('span', { class: 'hot-price' }, numberText('price', r.price)),
      h('span', { class: `hot-pct${tone}` }, numberText('pct', r.pct)),
    );
    menuTarget(el, () => ({ target: 'hot.row', ids: [r.symbol], data: r, title: `${rowCode(r)} · ${r.name}` }));
    return el;
  };
  const section = (market: HotMarket, top: string): HTMLElement => {
    const { open } = view.get();
    const shown = open.includes(top);
    const id = hotId(market, top);
    const name = t(`watch.hot.${top}`);
    const rows = last?.market === market ? (last.reply.tops.find((x) => x.id === top)?.rows ?? []) : [];
    const listed = rows.filter((r) => hasChart(r.symbol)).slice(0, LENGTH);
    const head = h(
      'div',
      { class: 'hot-head' },
      h('button', { type: 'button', class: 'hot-title', 'aria-expanded': String(shown), on: { click: () => view.set({ open: shown ? open.filter((x) => x !== top) : [...open, top] }) } }, icon(shown ? 'chevron-down' : 'chevron-right'), name),
      h('button', { type: 'button', class: 'icon-btn sm', tip: t('hot.asList'), 'aria-label': t('hot.asList'), on: { click: () => asList(id) } }, icon('list')),
    );
    menuTarget(head, () => ({ target: 'watchlist.item', ids: [id], title: name }));
    const none = last?.market === market && last.reply.state !== 'reading' ? t(rows.length > 0 ? 'hot.noChart' : 'hot.none') : t('hot.wait');
    return h('section', { class: 'hot-section', 'aria-label': name, data: { top } }, head, shown && (listed.length > 0 ? listed.map(row) : h('p', { class: 'hot-note' }, none)));
  };
  /** The same list in the watchlist, with its columns and 50 rows */
  const asList = (id: string): void => {
    commands.run('watchlist.switch', { id });
    if (!document.querySelector('[data-panel="watchlist"]:not([hidden])')) commands.run('panel.watchlist');
  };

  const draw = (): void => {
    const { market } = view.get();
    choice.replaceChildren(
      ...HOT_MARKETS.map((m) => h('button', { type: 'button', class: `hot-market${m === market ? ' on' : ''}`, 'aria-pressed': String(m === market), data: { market: m }, on: { click: () => view.set({ market: m }) } }, t(`watch.hot.${m}`))),
    );
    const at = list.scrollTop;
    const had = document.activeElement instanceof HTMLElement && list.contains(document.activeElement) ? [document.activeElement.closest<HTMLElement>('[data-top]')?.dataset.top, document.activeElement.dataset.symbol] : null;
    list.replaceChildren(...(failed ? [h('p', { class: 'hot-note', role: 'alert' }, failed)] : []), ...HOT[market].map((top) => section(market, top)));
    list.scrollTop = at;
    // What had the focus has it again.
    if (had) list.querySelector<HTMLElement>(`[data-top="${had[0]}"] ${had[1] ? `[data-symbol="${CSS.escape(had[1])}"]` : '.hot-title'}`)?.focus({ preventScroll: true });
  };
  const load = (): void => {
    window.clearTimeout(timer);
    asking?.abort();
    if (!on) return;
    if (document.hidden) return void (timer = window.setTimeout(load, MINUTE));
    const own = (asking = new AbortController());
    const { market } = view.get();
    askLists(`n=${ASKED}${LEAST[market] ?? ''}`, own.signal, market).then(
      (reply) => {
        if (own.signal.aborted) return;
        failed = '';
        // What was read last stays when nothing comes.
        if (reply.count > 0 || last?.market !== market) last = { market, reply };
        draw();
        timer = window.setTimeout(load, reply.state === 'reading' ? SOON : MINUTE);
      },
      (err: Error) => {
        if (own.signal.aborted || isAbort(err)) return;
        failed = t('hot.failed', { error: err.message });
        draw();
        timer = window.setTimeout(load, MINUTE);
      },
    );
  };

  host.append(h('div', { class: 'panel-head' }, h('span', { class: 'panel-title' }, t('panel.hot'))), choice, list);
  let { market } = view.get();
  const off = [
    contextMenus.register('hot.row', rowMenu),
    contextMenus.register('panel.tab', (x) => [{ id: 'own', order: 5, items: [x.ids?.[0] === 'hot' && { command: 'markets.movers' }] }]),
    prefs.on('panel.hot', () => {
      const now = view.get().market;
      draw();
      if (now !== market) load();
      market = now;
    }),
    workspace.events.on('active', (c) => list.querySelectorAll<HTMLElement>('.hot-row').forEach((el) => el.classList.toggle('current', el.dataset.symbol === c?.symbol))),
  ];
  draw();
  load();
  return {
    shown: (now) => {
      if (now === on) return;
      on = now;
      load();
    },
    destroy: () => {
      window.clearTimeout(timer);
      asking?.abort();
      off.forEach((f) => f());
    },
  };
}
