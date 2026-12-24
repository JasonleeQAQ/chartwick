import { argOf, charts } from '../../chart/host';
import { commands, type Command } from '../../core/commands';
import { shortSymbol } from '../../core/format';
import { t } from '../../core/i18n';
import type { WatchSymbol } from '../../net/types';
import { confirmDialog, promptDialog } from '../../ui/dialog';
import { writeText } from '../../ui/clipboard';
import { saveFile } from '../../ui/download';
import { h } from '../../ui/dom';
import { toast } from '../../ui/toast';
import { panels } from '../registry';
import { displayCommands } from './display-commands';
import { groups } from './display';
import { adoptCollapsed, edits, type SortKey } from './edits';
import { choose, interactive, walkCommands } from './interact';
import './later-messages';
import { facts } from './facts';
import { favorites } from './lists';
import { openListMenu, registerWatchMenus } from './menus';
import { isBare } from './model';
import type { Place } from './moves';
import { addText } from './paste';
import { picked } from './picked';
import { quotesOf } from './quotes';
import { holds, isFlagList, isHotList, labelOf, watchlists } from './service';
import { viewSettings } from './settings';
import { writeList } from './transfer';
import { watchView } from './view';

/** What the commands take. Without `id` they are about the open list. */
export interface WatchArg {
  symbol: string;
  symbols: string[];
  display: string;
  section: number;
  /** Symbol to add below */
  after: string;
  /** Key of a group that is no section */
  group: string;
  to: number | string;
  place: Place;
  id: string;
  key: SortKey;
  /** Names of symbols, as in a file */
  text: string;
  desc: boolean;
  anchor: HTMLElement;
}
const read = (raw: unknown): Partial<WatchArg> => argOf<WatchArg>(raw) as Partial<WatchArg>;
const plain = (key: string): string => t(key).replace('…', '');
const ask = (title: string, label: string, value = '', confirm?: string): Promise<string | null> =>
  promptDialog({ title: plain(title), label: t(label), value, confirm: confirm && t(confirm) });

const symbolsOf = (raw: unknown): string[] => {
  const { symbol, symbols } = read(raw);
  return symbols ?? (symbol ? [symbol] : []);
};
/** Those named, else that of the chart. */
const orChart = (raw: unknown): string[] => {
  const named = symbolsOf(raw);
  const c = charts.active()?.symbol;
  return named.length > 0 ? named : c ? [c] : [];
};
const entry = (symbol: string): WatchSymbol =>
  watchlists.active()?.sections.flatMap((s) => s.symbols).find((x) => x.symbol === symbol) ?? { symbol };
const sectionOf = (raw: unknown) => watchlists.active()?.sections[read(raw).section ?? 0];
/** What stands under a heading, one of the list's own or of a group */
const partOf = (raw: unknown): string[] => ((read(raw).section ?? 0) < 0 ? groups.all().get(read(raw).group ?? '') : sectionOf(raw)?.symbols.map((x) => x.symbol)) ?? [];
/** The list of a colour has a name and an order, but no sections or labels of its own. */
const ownList = (raw: unknown): boolean => !isFlagList(watchlists.get(read(raw).id)?.id) && changeable(raw);
/** That of a colour can be changed, one of the movers cannot. */
const changeable = (raw: unknown): boolean => !isHotList(watchlists.get(read(raw).id)?.id);
const headed = (): number[] => {
  const w = watchlists.active();
  return w ? w.sections.flatMap((_, i) => (isBare(w, i) ? [] : [i])) : [];
};

const saying = (symbols: readonly string[], n: number, list: string): string =>
  symbols.length === 1 ? t('watch.addTo.done', { symbol: shortSymbol(symbols[0]), name: list }) : t('watch.addTo.many', { n, name: list });
const told = (symbols: readonly string[], n: number, list: string): void => {
  if (n < 0) return;
  toast({ title: saying(symbols, n, list), timeout: 2000 });
};

const listCommands: Command[] = [
  {
    id: 'watchlist.lists',
    title: 'watch.switch',
    category: 'panel',
    hidden: true,
    run: (raw) => {
      const { anchor } = read(raw);
      if (anchor) openListMenu(anchor);
    },
  },
  {
    id: 'watchlist.openDialog',
    title: 'watch.openDialog',
    category: 'panel',
    icon: 'folder',
    keys: ['Shift+W'],
    run: async () => (await import('./lists-dialog')).openListsDialog(),
  },
  {
    id: 'watchlist.switch',
    title: 'watch.switch',
    category: 'panel',
    hidden: true,
    checked: (raw) => read(raw).id === watchlists.active()?.id,
    run: (raw) => {
      edits.open(read(raw).id ?? '');
      if ((raw as { show?: boolean } | undefined)?.show) panels.open('watchlist');
    },
  },
  {
    id: 'watchlist.favorite',
    title: 'watch.favorite',
    category: 'panel',
    icon: 'star',
    hidden: true,
    checked: (raw) => favorites.has(read(raw).id ?? watchlists.active()?.id ?? ''),
    run: (raw) => {
      const id = read(raw).id ?? watchlists.active()?.id;
      if (id) favorites.toggle(id);
    },
  },
  {
    id: 'watchlist.new',
    title: 'watch.new',
    category: 'panel',
    icon: 'plus',
    run: async (raw) => {
      const symbols = symbolsOf(raw).map(entry);
      const name = await ask('watch.new', 'watch.name', '', 'common.create');
      if (!name) return;
      // Made from the menu of a symbol, it takes the symbol and the open list stays open.
      if (symbols.length === 0) edits.make(name);
      else if (edits.make(name, [{ name: '', symbols }], false)) told(symbols.map((x) => x.symbol), symbols.length, name);
    },
  },
  {
    id: 'watchlist.copy',
    title: 'watch.copy',
    category: 'panel',
    icon: 'copy',
    run: async (raw) => {
      const w = watchlists.get(read(raw).id);
      const name = w && (await ask('watch.copy', 'watch.name', t('watch.copyName', { name: w.name }).slice(0, 80), 'common.create'));
      if (w && name) edits.make(name, w.sections);
    },
  },
  {
    id: 'watchlist.rename',
    title: 'watch.rename',
    category: 'panel',
    icon: 'pencil',
    when: ownList,
    run: async (raw) => {
      const w = watchlists.get(read(raw).id);
      const name = w && (await ask('watch.rename', 'watch.name', w.name, 'common.rename'));
      if (name) edits.list('watch.undo.rename', (x) => (x.name = name), w.id);
    },
  },
  {
    id: 'watchlist.delete',
    title: 'watch.delete',
    category: 'panel',
    icon: 'trash',
    when: (raw) => ownList(raw) && watchlists.all().length > 1,
    run: async (raw) => {
      const w = watchlists.get(read(raw).id);
      if (!w) return;
      const ok = await confirmDialog({ title: plain('watch.delete'), message: t('watch.delete.ask', { name: w.name }), confirm: t('common.delete'), danger: true });
      if (ok) edits.remove(w.id);
    },
  },
  {
    id: 'watchlist.clear',
    title: 'watch.clear',
    category: 'panel',
    icon: 'eraser',
    when: (raw) => changeable(raw) && watchlists.symbols(read(raw).id).length > 0,
    run: async (raw) => {
      const w = watchlists.get(read(raw).id);
      if (!w) return;
      const message = t('watch.clear.ask', { name: w.name, n: watchlists.symbols(w.id).length });
      if (await confirmDialog({ title: plain('watch.clear'), message, confirm: plain('watch.clear'), danger: true })) edits.clear(w.id);
    },
  },
  {
    id: 'watchlist.import',
    title: 'watch.import',
    category: 'panel',
    icon: 'upload',
    run: () => {
      const input = h('input', { type: 'file', accept: '.txt,.csv,text/plain' });
      input.addEventListener('change', async () => {
        const file = input.files?.[0];
        if (file) await (await import('./import-dialog')).openImport(file);
      });
      input.click();
    },
  },
  {
    id: 'watchlist.export',
    title: 'watch.export',
    category: 'panel',
    icon: 'download',
    when: (raw) => watchlists.symbols(read(raw).id).length > 0,
    run: async (raw) => {
      const w = watchlists.get(read(raw).id);
      if (!w) return;
      const symbols = watchlists.symbols(w.id);
      let names: Map<string, string | undefined>;
      try {
        const known = await facts.of(symbols);
        names = new Map(symbols.map((s, i) => [s, known[i]?.ticker]));
      } catch (err) {
        return void toast({ title: t('watch.export.failed', { error: (err as Error).message }), kind: 'error' });
      }
      saveFile(`${w.name || t('watch.unnamed')}.txt`, writeList(w.sections, (s) => names.get(s) ?? s));
    },
  },
];

const rowCommands: Command[] = [
  {
    id: 'watchlist.open',
    title: 'watch.open',
    category: 'panel',
    icon: 'chart',
    hidden: true,
    run: (raw) => {
      const { symbol } = read(raw);
      if (!symbol) return;
      charts.host?.setSymbol(symbol);
      // There the list lies over the chart that was asked for.
      panels.uncover();
    },
  },
  {
    id: 'watchlist.add',
    title: 'watch.addCurrent',
    category: 'panel',
    icon: 'plus',
    keys: ['Alt+W'],
    keysFor: (raw) => read(raw).section === undefined && orChart(raw).join() === charts.active()?.symbol,
    when: (raw) => changeable(raw) && orChart(raw).some((s) => !watchlists.has(s)),
    run: (raw) => {
      const symbols = orChart(raw);
      const n = edits.add(symbols.map((symbol) => ({ symbol, display: read(raw).display })), { section: read(raw).section });
      // The list may be scrolled elsewhere, or not on screen at all.
      if (n > 0) told(symbols, n, watchlists.active()?.name ?? '');
    },
  },
  {
    id: 'watchlist.addSymbol',
    title: 'watch.add',
    category: 'panel',
    icon: 'plus',
    when: () => changeable(undefined),
    run: (raw) => commands.run('symbol.search', { mode: 'add', section: read(raw).section, after: read(raw).after }),
  },
  {
    id: 'watchlist.addTo',
    title: 'watch.addTo',
    category: 'panel',
    hidden: true,
    checked: (raw) => {
      const w = watchlists.get(read(raw).id ?? '');
      return orChart(raw).every((s) => holds(w, s));
    },
    run: (raw) => {
      const symbols = orChart(raw);
      const w = watchlists.get(read(raw).id ?? '');
      if (!w || symbols.every((s) => holds(w, s))) return;
      // Into a list that is not seen: so it can be taken back there.
      edits.add(symbols.map((s) => ({ ...entry(s), display: read(raw).display ?? entry(s).display })), { id: w.id, offer: (n) => saying(symbols, n, w.name) });
    },
  },
  {
    id: 'watchlist.moveTo',
    title: 'watch.moveTo',
    category: 'panel',
    hidden: true,
    when: (raw) => ownList(undefined) && read(raw).id !== watchlists.active()?.id && symbolsOf(raw).some(watchlists.has),
    run: (raw) => {
      const gone = new Set(symbolsOf(raw));
      edits.transfer(gone, read(raw).id ?? '');
      picked.replace(picked.list().filter((s) => watchlists.has(s)));
    },
  },
  {
    id: 'watchlist.copySymbols',
    title: 'watch.copySymbols',
    category: 'panel',
    icon: 'copy',
    hidden: true,
    when: (raw) => symbolsOf(raw).length > 0,
    run: async (raw) => {
      const symbols = symbolsOf(raw);
      // As a file has them; without an answer the names of this program, which are read back as well.
      const known = await facts.of(symbols).catch(() => []);
      await writeText(symbols.map((s, i) => known[i]?.ticker ?? s).join(','));
      toast({ title: t('watch.copied', { list: symbols.length > 3 ? `${symbols.slice(0, 3).map(shortSymbol).join(', ')} … (${symbols.length})` : symbols.map(shortSymbol).join(', ') }), timeout: 1500 });
    },
  },
  {
    id: 'watchlist.paste',
    title: 'watch.paste',
    category: 'panel',
    icon: 'paste',
    when: () => changeable(undefined),
    run: async (raw) => {
      const { section, after } = read(raw);
      let { text } = read(raw);
      try {
        text ??= await navigator.clipboard.readText();
      } catch {
        return void toast({ title: t('watch.paste.blocked') });
      }
      await addText(text, { section, after });
    },
  },
  {
    id: 'watchlist.remove',
    title: 'watch.remove',
    category: 'panel',
    icon: 'x',
    hidden: true,
    when: (raw) => changeable(undefined) && symbolsOf(raw).some(watchlists.has),
    run: (raw) => {
      const gone = new Set(symbolsOf(raw));
      edits.drop(gone);
      picked.replace(picked.list().filter((s) => !gone.has(s)));
    },
  },
  {
    id: 'watchlist.move',
    title: 'watch.move',
    category: 'panel',
    hidden: true,
    checked: (raw) => {
      const s = watchlists.active()?.sections[Number(read(raw).to)];
      return symbolsOf(raw).every((x) => s?.symbols.some((y) => y.symbol === x));
    },
    run: (raw) => {
      const { to } = read(raw);
      // Those that are there already keep their place.
      const there = new Set(watchlists.active()?.sections[Number(to)]?.symbols.map((x) => x.symbol));
      if (typeof to === 'number') edits.move(symbolsOf(raw).filter((s) => !there.has(s)), { section: to, before: null });
    },
  },
  {
    id: 'watchlist.place',
    title: 'watch.move',
    category: 'panel',
    hidden: true,
    run: (raw) => {
      const { place } = read(raw);
      if (place) edits.move(symbolsOf(raw), place);
    },
  },
  {
    id: 'watchlist.shift',
    title: 'watch.position',
    category: 'panel',
    hidden: true,
    when: (raw) => {
      if (!changeable(undefined)) return false;
      const set = new Set(symbolsOf(raw));
      const { to } = read(raw);
      return (watchlists.active()?.sections ?? []).some(({ symbols }) => {
        const mine = symbols.flatMap((x, i) => (set.has(x.symbol) ? [i] : []));
        if (mine.length === 0) return false;
        const up = to === 'up' || to === 'top';
        return mine.some((i, n) => i !== (up ? n : symbols.length - mine.length + n));
      });
    },
    run: (raw) => edits.shift(symbolsOf(raw), read(raw).to as 'up'),
  },
  {
    id: 'watchlist.label',
    title: 'watch.label',
    category: 'panel',
    icon: 'pencil',
    hidden: true,
    when: ownList,
    run: async (raw) => {
      const { symbol } = read(raw);
      if (!symbol || !watchlists.has(symbol)) return;
      const v = await ask('watch.label', 'watch.name', labelOf(entry(symbol)));
      if (v) edits.label(symbol, v);
    },
  },
  {
    id: 'watchlist.selectAll',
    title: 'watch.selectAll',
    category: 'panel',
    hidden: true,
    when: () => (watchView.get()?.rows.items.some((it) => it.kind === 'row' && !picked.has(it.symbol)) ?? false),
    // What is not on screen because its section is closed must not be deleted unseen.
    run: () => picked.replace(watchView.get()?.rows.items.flatMap((it) => (it.kind === 'row' ? [it.symbol] : [])) ?? []),
  },
  {
    id: 'watchlist.select',
    title: 'watch.select',
    category: 'panel',
    icon: 'check',
    hidden: true,
    run: (raw) => {
      const { symbol } = read(raw);
      if (symbol) choose(symbol);
    },
  },
  { id: 'watchlist.selectNone', title: 'watch.picked.clear', category: 'panel', hidden: true, when: () => picked.size > 0, run: () => picked.clear() },
  {
    id: 'watchlist.compare',
    title: 'watch.compare',
    category: 'chart',
    icon: 'compare',
    hidden: true,
    when: (raw) => commands.enabled('compare.add') && symbolsOf(raw).some((s) => s !== charts.active()?.symbol),
    run: (raw) => {
      const own = charts.active()?.symbol;
      const go = (): void => symbolsOf(raw).filter((s) => s !== own).forEach((symbol) => commands.run('compare.add', { symbol }));
      const undo = charts.host?.undo;
      if (undo) undo.group(t('watch.compare'), go);
    },
  },
  {
    id: 'watchlist.sort',
    title: 'watch.sort',
    category: 'panel',
    hidden: true,
    when: () => changeable(undefined),
    run: async (raw) => {
      const { key = 'symbol', desc = false, section } = read(raw);
      const id = watchlists.active()?.id;
      const symbols = section === undefined ? watchlists.symbols() : (sectionOf(raw)?.symbols.map((x) => x.symbol) ?? []);
      const quote = key === 'symbol' ? () => undefined : await quotesOf(symbols);
      if (watchlists.active()?.id === id) edits.sort(key, desc, quote, section);
    },
  },
];

const sectionCommands: Command[] = [
  {
    id: 'watchlist.section.add',
    title: 'watch.section.add',
    category: 'panel',
    icon: 'list',
    when: ownList,
    run: async (raw) => {
      const name = await ask('watch.section.add', 'watch.section.name', '', 'common.add');
      const { section } = read(raw);
      if (name) edits.addSection(name, section === undefined ? undefined : section + 1);
    },
  },
  {
    id: 'watchlist.section.here',
    title: 'watch.section.here',
    category: 'panel',
    icon: 'list',
    hidden: true,
    when: ownList,
    run: async (raw) => {
      const { symbol } = read(raw);
      const name = symbol && (await ask('watch.section.here', 'watch.section.name', '', 'common.add'));
      if (name) edits.split(symbol, name);
    },
  },
  ...[true, false].map(
    (shut): Command => ({
      id: shut ? 'watchlist.section.closeAll' : 'watchlist.section.openAll',
      title: shut ? 'watch.section.closeAll' : 'watch.section.openAll',
      category: 'panel',
      icon: shut ? 'collapse' : 'expand',
      when: () => {
        const { group } = viewSettings.get();
        if (group === 'section') return headed().some((i) => Boolean(watchlists.active()?.sections[i].collapsed) !== shut);
        return Array.from(groups.all().keys()).some((k) => groups.isShut(k) !== shut);
      },
      run: () => (viewSettings.get().group === 'section' ? edits.collapse(shut) : groups.close(shut)),
    }),
  ),
  {
    id: 'watchlist.section.rename',
    title: 'watch.section.rename',
    category: 'panel',
    icon: 'pencil',
    hidden: true,
    run: async (raw) => {
      const { section = 0 } = read(raw);
      const s = sectionOf(raw);
      const name = s && (await ask('watch.section.rename', 'watch.section.name', s.name, 'common.rename'));
      if (name) edits.list('watch.undo.section', (w) => w.sections[section] && (w.sections[section].name = name));
    },
  },
  {
    id: 'watchlist.section.delete',
    title: 'watch.section.delete',
    category: 'panel',
    icon: 'trash',
    hidden: true,
    // Only the heading goes, and that can be undone: no question.
    run: (raw) => edits.dropSection(read(raw).section ?? 0),
  },
  {
    id: 'watchlist.section.move',
    title: 'watch.section.up',
    category: 'panel',
    hidden: true,
    when: (raw) => headed().includes((read(raw).section ?? 0) + Number(read(raw).to)),
    run: (raw) => {
      const { section = 0, to } = read(raw);
      edits.moveSection(section, Number(to) < 0 ? section - 1 : section + 2);
    },
  },
  {
    id: 'watchlist.section.place',
    title: 'watch.section.up',
    category: 'panel',
    hidden: true,
    run: (raw) => edits.moveSection(read(raw).section ?? 0, Number(read(raw).to)),
  },
  {
    id: 'watchlist.section.toggle',
    title: 'watch.section.toggle',
    category: 'panel',
    hidden: true,
    run: (raw) => {
      const { section = 0, group = '' } = read(raw);
      if (section < 0) groups.close(!groups.isShut(group), [group]);
      else edits.collapse(!sectionOf(raw)?.collapsed, [section]);
    },
  },
  {
    id: 'watchlist.section.select',
    title: 'watch.section.select',
    category: 'panel',
    icon: 'check',
    hidden: true,
    when: (raw) => partOf(raw).length > 0,
    run: (raw) => {
      const { section = 0, group = '' } = read(raw);
      const symbols = partOf(raw);
      // Chosen rows are to be seen.
      if (section < 0) groups.close(false, [group]);
      else edits.collapse(false, [section]);
      picked.replace(symbols);
    },
  },
];

export function registerWatchlist(): () => void {
  adoptCollapsed();
  const off = [commands.register([...listCommands, ...rowCommands, ...sectionCommands, ...displayCommands, ...walkCommands]), registerWatchMenus(), watchView.each(interactive)];
  return () => off.reverse().forEach((f) => f());
}
