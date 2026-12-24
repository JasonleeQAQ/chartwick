import { charts } from '../../chart/host';
import { commands, type Command } from '../../core/commands';
import { shortSymbol } from '../../core/format';
import { t } from '../../core/i18n';
import { wallClock } from '../../core/time';
import { edits } from '../../panels/watchlist/edits';
import { writeText } from '../../ui/clipboard';
import { saveFile } from '../../ui/download';
import { toast } from '../../ui/toast';
import { toCsv, toTabs } from '../paper/csv';
import { askHeld } from './adjust';
import type { NewEntry } from './commands';
import { desk, shown } from './current';
import { COLS, getLook, GROUPS, PLOTS, setLook, SHAPES, TABS } from './desk';
import { openForm } from './form';
import { registerMenus } from './menus';
import { decimal, heldAt, localToday, newId, symbolsOf, type Op } from './model';
import { openOffers, skipOffers, takeOffers } from './offers';
import { freeName, mayCreate, openSettings } from './settings';
import { showPortfolio } from './show';
import { portfolios } from './store';
import { txText } from './text';
import { SPANS, type Holding, type Offer, type Portfolio, type Tx, type TxType } from './types';

/** What a command is about; the open portfolio where none is named */
export interface PfArg {
  portfolio?: string;
  tx?: string;
  symbol?: string;
  short?: boolean;
  type?: TxType;
  symbols?: string[];
  offer?: Offer;
  text?: string;
}

const of = (raw: unknown): PfArg => (raw ?? {}) as PfArg;
const idOf = (raw: unknown): string => of(raw).portfolio ?? desk()?.id ?? '';
const dataOf = (raw: unknown): Portfolio | undefined => portfolios.get(idOf(raw));
const txOf = (raw: unknown): Tx | undefined => dataOf(raw)?.txs.find((x) => x.id === of(raw).tx);
/** The line of the report; only of the open portfolio is there one. */
const holdingOf = (raw: unknown): Holding | undefined => {
  const d = desk();
  return d?.fresh && d.id === idOf(raw) ? d.report?.holdings.find((x) => x.symbol === of(raw).symbol && x.short === (of(raw).short ?? false)) : undefined;
};
const failed = (err: unknown): void => void toast({ title: t('pf.failed'), body: (err as Error).message, kind: 'error' });

/** A form for a new entry, of a portfolio that is made first when there is none */
export async function addEntry(e: NewEntry & { portfolio?: string; type?: TxType; qty?: string } = {}): Promise<void> {
  try {
    await portfolios.load();
  } catch (err) {
    return failed(err);
  }
  const form = (id: string): void =>
    openForm({
      portfolio: id,
      tx: { type: e.type ?? 'buy', symbol: e.symbol, date: e.date && e.date <= localToday() ? e.date : undefined, qty: e.qty, price: e.price === undefined ? undefined : decimal(e.price, 10) },
      onSaved: (to) => {
        setLook({ id: to });
        if (!desk()) toast({ title: t('pf.added', { name: portfolios.get(to)?.name ?? '' }), action: { label: t('pf.show'), run: () => void showPortfolio(to) } });
      },
    });
  const list = portfolios.list();
  const id = e.portfolio ?? (portfolios.get(getLook().id) ? getLook().id : list[0]?.id);
  if (id) form(id);
  else openSettings(undefined, (made) => (setLook({ id: made }), form(made)));
}

async function showOnChart(tx: Tx): Promise<void> {
  const c = charts.active();
  if (!c || !tx.symbol) return;
  if (!commands.get('portfolio.marks')?.checked?.()) commands.run('portfolio.marks');
  await commands.start('markets.chart', { symbol: tx.symbol });
  const time = tx.at ?? Date.parse(`${tx.date}T12:00:00Z`) / 1000;
  const go = (): void => void c.goTo(time);
  if (c.symbol === tx.symbol && c.data.length > 0 && !c.loading) return go();
  const stop = c.events.on('status', (s) => {
    if (s.state === 'loading') return;
    stop();
    if (s.state === 'ready') go();
  });
}

const copied = async (text: string): Promise<void> => {
  await writeText(text);
  toast({ title: t('pf.copied'), timeout: 2000 });
};

const hidden = { category: 'view', hidden: true } as const;
const there = (raw: unknown): boolean => dataOf(raw) !== undefined;
const list = (): Command[] => [
  { ...hidden, id: 'portfolio.open', title: 'pf.open', icon: 'portfolio', checked: (raw) => desk()?.id === of(raw).portfolio, run: (raw) => showPortfolio(idOf(raw)) },
  { ...hidden, id: 'portfolio.new', title: 'pf.new', icon: 'plus', run: () => openSettings(undefined, (id) => setLook({ id })) },
  { ...hidden, id: 'portfolio.edit', title: 'pf.edit', icon: 'settings', when: there, run: (raw) => openSettings(idOf(raw)) },
  { ...hidden, id: 'portfolio.duplicate', title: 'pf.duplicate', icon: 'copy', when: there, run: (raw) => {
    const p = dataOf(raw);
    if (!p || !mayCreate()) return;
    setLook({ id: portfolios.create({ ...structuredClone(p), name: freeName(t('pf.copyOf', { name: p.name })), createdAt: Math.floor(Date.now() / 1000), txs: p.txs.map((x) => ({ ...x, id: newId('t') })) }) });
  } },
  { ...hidden, id: 'portfolio.remove', title: 'pf.remove', icon: 'trash', when: there, run: (raw) => portfolios.remove(idOf(raw)) },
  { ...hidden, id: 'portfolio.deleted', title: 'pf.deleted', icon: 'trash', run: async () => (await import('./deleted')).openDeleted() },
  { ...hidden, id: 'portfolio.import', title: 'pf.import', icon: 'upload', run: async (raw) => (await import('./import')).openImport(of(raw).portfolio, (id) => setLook({ id })) },
  { ...hidden, id: 'portfolio.export', title: 'pf.export', icon: 'download', when: (raw) => (dataOf(raw)?.txs.length ?? 0) > 0, run: async (raw) => (await import('./export')).saveCsv([dataOf(raw) as Portfolio]) },
  { ...hidden, id: 'portfolio.exportAll', title: 'pf.exportAll', icon: 'download', when: () => portfolios.list().filter((p) => p.data.txs.length > 0).length > 1, run: async () => (await import('./export')).saveCsv(portfolios.list().map((p) => p.data)) },
  { ...hidden, id: 'portfolio.xlsx', title: 'pf.xlsx', icon: 'download', when: (raw) => (dataOf(raw)?.txs.length ?? 0) > 0, run: async (raw) => {
    const id = idOf(raw);
    const d = desk();
    const report = d?.id === id && d.fresh ? d.report : await import('./api').then((m) => m.getReport(id));
    (await import('./export')).saveXlsx(dataOf(raw) as Portfolio, report);
  } },
  { ...hidden, id: 'portfolio.watchlist', title: 'pf.watchlist', icon: 'star', when: (raw) => (of(raw).symbols ?? held(raw)).length > 0, run: (raw) => {
    const symbols = of(raw).symbols ?? held(raw);
    const name = dataOf(raw)?.name ?? '';
    if (edits.make(name, [{ name: '', symbols: symbols.map((symbol) => ({ symbol })) }])) toast({ title: t('pf.watchlist.done', { name, n: symbols.length }) });
  } },
  { ...hidden, id: 'portfolio.tab', title: 'pf.view', checked: (raw) => getLook().tab === raw, run: (raw) => setLook({ tab: TABS.find((x) => x === raw) }) },
  { ...hidden, id: 'portfolio.span', title: 'pf.span', checked: (raw) => getLook().span === raw, run: (raw) => setLook({ span: SPANS.find((x) => x === raw) }) },
  { ...hidden, id: 'portfolio.plot', title: 'pf.plot', checked: (raw) => getLook().plot === raw, run: (raw) => setLook({ plot: PLOTS.find((x) => x === raw) }) },
  { ...hidden, id: 'portfolio.group', title: 'pf.group', checked: (raw) => getLook().group === raw, run: (raw) => setLook({ group: GROUPS.find((x) => x === raw) }) },
  { ...hidden, id: 'portfolio.shape', title: 'pf.shape', checked: (raw) => getLook().shape === raw, run: (raw) => setLook({ shape: SHAPES.find((x) => x === raw) }) },
  { ...hidden, id: 'portfolio.cols', title: 'pf.cols', checked: (raw) => getLook().cols === raw, run: (raw) => setLook({ cols: COLS.find((x) => x === raw) }) },
  { ...hidden, id: 'portfolio.by', title: 'pf.by', checked: (raw) => getLook().by === raw, run: (raw) => setLook({ by: GROUPS.find((x) => x === raw) }) },
  { ...hidden, id: 'portfolio.closed', title: 'pf.closed', checked: () => getLook().closed, run: () => setLook({ closed: !getLook().closed }) },
  { ...hidden, id: 'portfolio.undo', title: 'cmd.undo', icon: 'undo', keys: ['Mod+Z'], keysFirst: true, when: () => desk() !== null, run: () => portfolios.back() },
  { ...hidden, id: 'portfolio.redo', title: 'cmd.redo', icon: 'redo', keys: ['Mod+Y', 'Mod+Shift+Z'], keysFirst: true, when: () => desk() !== null, run: () => portfolios.back(true) },
  { ...hidden, id: 'portfolio.tx.add', title: 'pf.tx.add', icon: 'plus', run: (raw) => {
    const a = of(raw);
    const p = dataOf(raw);
    const out = a.type === 'sell' || a.type === 'cover';
    const qty = out && p && a.symbol ? heldAt(p, a.symbol, a.type === 'cover', localToday()) : 0;
    return addEntry({ portfolio: idOf(raw) || undefined, symbol: a.symbol, type: a.type, qty: qty > 0 ? decimal(qty) : undefined });
  } },
  { ...hidden, id: 'portfolio.tx.edit', title: 'pf.tx.edit', icon: 'pencil', when: (raw) => txOf(raw) !== undefined, run: (raw) => {
    const was = txOf(raw);
    if (was) openForm({ portfolio: idOf(raw), tx: was, was });
  } },
  { ...hidden, id: 'portfolio.tx.duplicate', title: 'pf.tx.duplicate', icon: 'copy', when: (raw) => txOf(raw) !== undefined, run: (raw) => {
    const x = txOf(raw);
    if (x) openForm({ portfolio: idOf(raw), tx: { ...x, date: localToday() } });
  } },
  { ...hidden, id: 'portfolio.tx.remove', title: 'pf.tx.remove', icon: 'trash', when: (raw) => txOf(raw) !== undefined, run: (raw) => {
    const was = txOf(raw);
    if (was) drop(idOf(raw), [was], txText(was));
  } },
  { ...hidden, id: 'portfolio.tx.chart', title: 'pf.tx.chart', icon: 'type-candles', when: (raw) => Boolean(txOf(raw)?.symbol), run: (raw) => showOnChart(txOf(raw) as Tx) },
  { ...hidden, id: 'portfolio.copyText', title: 'pf.copy', icon: 'copy', run: (raw) => copied(of(raw).text ?? '') },
  { ...hidden, id: 'portfolio.holding.set', title: 'pf.holding.set', icon: 'pencil', when: (raw) => holdingOf(raw) !== undefined, run: async (raw) => {
    const x = holdingOf(raw);
    if (x) await askHeld(idOf(raw), x);
  } },
  { ...hidden, id: 'portfolio.holding.txs', title: 'pf.holding.txs', icon: 'table', run: (raw) => {
    const { symbol } = of(raw);
    filter.set(symbol ? shortSymbol(symbol) : '');
    setLook({ tab: 'transactions' });
  } },
  { ...hidden, id: 'portfolio.holding.remove', title: 'pf.holding.remove', icon: 'trash', run: (raw) => {
    const { symbol } = of(raw);
    const mine = dataOf(raw)?.txs.filter((x) => x.symbol === symbol) ?? [];
    if (symbol && mine.length > 0) drop(idOf(raw), mine, t('pf.holding.all', { symbol: shortSymbol(symbol), n: mine.length }));
  } },
  { ...hidden, id: 'portfolio.offers', title: 'pf.offers.title', icon: 'check', when: () => (desk()?.report?.offers.length ?? 0) > 0, run: openOffers },
  { ...hidden, id: 'portfolio.offer.take', title: 'pf.offer.take', icon: 'check', run: (raw) => {
    const { offer } = of(raw);
    if (offer) takeOffers(idOf(raw), [offer]);
  } },
  { ...hidden, id: 'portfolio.offer.skip', title: 'pf.offer.skip', icon: 'x', run: (raw) => {
    const { offer } = of(raw);
    if (offer) skipOffers(idOf(raw), [offer]);
  } },
  { ...hidden, id: 'portfolio.offers.back', title: 'pf.offers.back', icon: 'undo', when: (raw) => (dataOf(raw)?.skip?.length ?? 0) > 0, run: (raw) => {
    const keys = dataOf(raw)?.skip ?? [];
    portfolios.change(idOf(raw), [{ op: 'skip', keys, on: false }], t('pf.offers.back'));
  } },
  { ...hidden, id: 'portfolio.table.copy', title: 'pf.table.copy', icon: 'copy', when: () => shown() !== null, run: () => {
    const x = shown()?.table();
    return x && copied([x.head, ...x.rows].map(toTabs).join('\n'));
  } },
  { ...hidden, id: 'portfolio.table.csv', title: 'pf.table.csv', icon: 'download', when: () => shown() !== null && desk()?.data !== undefined, run: async () => {
    const s = shown();
    const p = desk()?.data;
    if (!s || !p) return;
    const x = s.table();
    (await import('./export')).saveTable(p, s.title, toCsv(x.head, x.rows));
  } },
  { ...hidden, id: 'portfolio.image', title: 'pf.image', icon: 'camera', when: () => shown()?.image !== undefined, run: async () => {
    const s = shown();
    const canvas = s?.image?.();
    const blob = canvas && (await new Promise<Blob | null>((ok) => canvas.toBlob(ok, 'image/png')));
    if (blob) saveFile(`${desk()?.data?.name ?? ''} ${s?.title ?? ''}.png`, blob);
  } },
];

/** What is held now, for a watchlist */
const held = (raw: unknown): string[] => {
  const p = dataOf(raw);
  const today = wallClock(Date.now() / 1000, 'local').toISOString().slice(0, 10);
  return p ? symbolsOf(p).filter((s) => heldAt(p, s, false, today) > 0 || heldAt(p, s, true, today) > 0) : [];
};

function drop(id: string, txs: readonly Tx[], what: string): void {
  const undo = portfolios.change(id, txs.map((was): Op => ({ op: 'drop', was })), `${t('pf.undo.drop')}: ${what}`);
  if (undo) toast({ title: t('pf.dropped', { what }), action: { label: t('cmd.undo'), run: undo } });
}

/** The words the list of transactions is searched for */
export const filter = {
  text: '',
  hear: null as ((text: string) => void) | null,
  set(text: string): void {
    this.text = text;
    this.hear?.(text);
  },
};

let users = 0;
let off: Array<() => void> = [];
/** Registers the commands and menus of the page as long as somebody uses them: the page, or a chart with marks. */
export function useActions(): () => void {
  if (users++ === 0) off = [commands.register(list()), registerMenus()];
  let done = false;
  return () => {
    if (done) return;
    done = true;
    if (--users === 0) off.splice(0).forEach((f) => f());
  };
}
