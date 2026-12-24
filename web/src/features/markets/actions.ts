import { charts } from '../../chart/host';
import { type Command, commands } from '../../core/commands';
import { deepEqual } from '../../core/equal';
import { moversCountry } from './countries';
import { shortSymbol } from '../../core/format';
import { t } from '../../core/i18n';
import { canGrow } from '../../layout/edits';
import { workspace } from '../../layout/workspace';
import { writeText } from '../../ui/clipboard';
import { confirmDialog, promptDialog } from '../../ui/dialog';
import { saveFile } from '../../ui/download';
import { toast } from '../../ui/toast';
import { toCsv, toTabs } from '../paper/csv';
import { openColumns } from './bar';
import { openCondition } from './condition-form';
import { askPage } from './data';
import { hasChart } from './coins';
import { poolOf, poolPage } from './pools';
import { cellText, groupName, numberText, rowCode } from './format';
import { colName, market, mt, type MarketId } from './market';
import { amount, headName, rateNow } from './display';
import { isParam } from './params';
import { ofPeriod, type Period } from './fundamental';
import { isNumber, MOST_THEN, presetScreen, unfiltered, withCondition, type ColumnId, type ColumnSet, type NumberId, type PresetId, type SortId } from './model';
import type { View } from './page';
import { legendCommands } from './heat-legend';
import { picture, pictureBlob } from './heatmap-picture';
import { openedAs, recent, screens } from './screens';
import { floor, groupBy, heat, screen, spanOf, venue, type Heat } from './state';
import type { TabId } from './tabs';
import { candleNames } from './technical-view';
import type { GroupRow, StockRow } from './types';

interface Arg {
  symbol?: string;
  /** Number of a chart in the layout */
  to?: number;
  column?: ColumnId | 'symbol';
  up?: boolean;
  /** Sorted by this too, among those equal in the others */
  also?: boolean;
  by?: number;
  set?: ColumnSet;
  sector?: string;
  preset?: PresetId;
  id?: string;
  row?: StockRow;
  market?: MarketId;
  tab?: TabId;
  /** The least size in the lists of movers */
  floor?: number;
  venue?: string;
  industry?: string;
  rows?: StockRow[];
  period?: Period;
  /** The period for all columns that have it, or one more column beside */
  how?: 'all' | 'beside';
  group?: GroupRow;
}
const read = (raw: unknown): Arg => (raw ?? {}) as Arg;
/** The saved screen that is named, else the one that is open */
const meant = (raw: unknown): ReturnType<typeof screens.get> => (read(raw).id === undefined ? openedAs().own : screens.get(read(raw).id ?? ''));
const close = (): void => void commands.run('markets.close');
/** Rows in one file at most; the server has fewer */
const MOST = 20_000;

/** An amount in another currency has more digits than it is worth. */
const filed = (v: number | undefined): number | undefined => (v !== undefined && rateNow() ? Number(v.toPrecision(8)) : v);

async function exportCsv(): Promise<void> {
  const s = screen.get();
  const rows: StockRow[] = [];
  let asOf = 0;
  for (let total = 1; rows.length < total && rows.length < MOST; ) {
    const r = await askPage(s, rows.length, undefined, 1000);
    total = r.total;
    asOf = r.priceAt ?? r.asOf;
    if (r.rows.length === 0) break;
    rows.push(...r.rows);
  }
  const head = [colName('symbol'), colName('name'), ...s.cols.map(headName)];
  const cell = (c: ColumnId, r: StockRow): string | number | null => (c === 'candles' ? candleNames(r[c] ?? 0) : c === 'exDays' ? (r.ex ?? null) : isNumber(c) ? (filed(amount(c, r[c])) ?? null) : cellText(c, r));
  const day = new Date((asOf || Date.now() / 1000) * 1000).toISOString().slice(0, 16).replace('T', '-');
  saveFile(`${{ stocks: 'stocks', hk: 'hong-kong', cn: 'china', jp: 'tokyo', funds: 'etfs', coins: 'crypto', pairs: 'crypto-pairs', pools: 'dex-pools' }[market.id]}-${day}.csv`, new Blob([toCsv(head, rows.map((r) => [rowCode(r), r.name, ...s.cols.map((c) => cell(c, r))]))], { type: 'text/csv;charset=utf-8' }));
}

/** A part of the heatmap's settings with the value it would get; `span` belongs to the colour that is shown. */
type HeatArg = Partial<Omit<Heat, 'spans'>> & { span?: number };
const heatPart = ({ span, ...rest }: HeatArg): Partial<Heat> => {
  const now = heat.get();
  return span === undefined ? rest : { ...rest, spans: { ...now.spans, [now.color]: span } };
};

/** Commands that make sense only while the page is there. */
export const pageCommands = (view: () => View | null): Command[] => {
  const hidden = { category: 'view', hidden: true } as const;
  const onScreener = (): boolean => view()?.el.querySelector('.mk-grid') !== null && view() !== null;
  return [
    { ...hidden, id: 'markets.refresh', title: 'mkt.refresh', icon: 'refresh', run: () => view()?.refresh() },
    { ...hidden, id: 'markets.show', title: 'mkt.openChart', run: (raw) => { const { symbol } = read(raw); if (symbol && hasChart(symbol)) charts.host?.setSymbol(symbol); } },
    {
      ...hidden,
      id: 'markets.chart',
      title: 'mkt.openChart',
      icon: 'chart',
      run: (raw) => {
        const { symbol, to } = read(raw);
        if (!symbol) return;
        if (!hasChart(symbol)) return void toast({ title: mt('mkt.noChart') });
        if (to === undefined) charts.host?.setSymbol(symbol);
        else commands.run('layout.openIn', { symbol, to });
        commands.run('markets.close', { back: to === undefined });
      },
    },
    {
      ...hidden,
      id: 'markets.newCell',
      title: 'layout.newCell',
      icon: 'layout',
      when: () => canGrow(),
      run: (raw) => {
        commands.run('layout.openInNewCell', { symbol: read(raw).symbol });
        close();
      },
    },
    {
      ...hidden,
      id: 'markets.compare',
      title: 'watch.compare',
      icon: 'compare',
      when: (raw) => commands.enabled('watchlist.compare', { symbol: read(raw).symbol }),
      run: (raw) => {
        commands.run('watchlist.compare', { symbol: read(raw).symbol });
        close();
      },
    },
    {
      ...hidden,
      id: 'markets.copyRow',
      title: 'mkt.copyRow',
      icon: 'copy',
      run: (raw) => {
        const { row } = read(raw);
        return row && writeText(toTabs([rowCode(row), row.name, ...screen.get().cols.map((c) => cellText(c, row))]));
      },
    },
    {
      ...hidden,
      id: 'markets.poolPage',
      title: 'mkt.pool.page',
      icon: 'external',
      run: (raw) => {
        const url = poolPage(read(raw).symbol ?? '');
        if (url) window.open(url, '_blank', 'noopener,noreferrer');
      },
    },
    { ...hidden, id: 'markets.poolAddress', title: 'mkt.pool.address', icon: 'copy', run: (raw) => { const p = poolOf(read(raw).symbol ?? ''); return p && writeText(p.address); } },
    {
      ...hidden,
      id: 'markets.sector',
      title: 'mkt.sector',
      icon: 'filter',
      checked: (raw) => {
        const { sectors } = screen.get();
        const { sector } = read(raw);
        return sector ? sectors.length === 1 && sectors[0] === sector : sectors.length === 0;
      },
      // A second time shows all again.
      run: (raw) => {
        const { sectors } = screen.get();
        const want = market.now.kinds.filter((s) => s === read(raw).sector);
        screen.set({ sectors: deepEqual(sectors, want) ? [] : want });
      },
    },
    {
      ...hidden,
      id: 'markets.sort',
      title: 'mkt.sort.down',
      icon: 'sort',
      checked: (raw) => {
        const { column, up, also } = read(raw);
        const s = screen.get();
        if (also) return s.then.some((x) => x.col === column && x.up === up);
        return up !== undefined && s.sort === column && s.up === up;
      },
      run: (raw) => {
        const { column, up, also } = read(raw);
        const s = screen.get();
        if (!column) return;
        const col = column as SortId;
        if (!also || s.sort === col) return screen.set({ sort: col, up: up ?? (s.sort === col ? !s.up : !isNumber(col)), then: also ? s.then : [] });
        // One more to go by among equals: a second time turns it round, a third time takes it away.
        const was = s.then.find((x) => x.col === col);
        const first = !isNumber(col);
        if (!was && s.then.length >= MOST_THEN) return void toast({ title: t('mkt.sort.full', { n: MOST_THEN + 1 }) });
        const next = up !== undefined ? (was?.up === up ? null : { col, up }) : !was ? { col, up: first } : was.up === first ? { col, up: !first } : null;
        screen.set({ then: was ? s.then.flatMap((x) => (x !== was ? [x] : next ? [next] : [])) : next ? [...s.then, next] : s.then });
      },
    },
    {
      ...hidden,
      id: 'markets.column',
      title: 'mkt.column.hide',
      icon: 'x',
      checked: (raw) => screen.get().cols.includes(read(raw).column as ColumnId),
      when: (raw) => {
        const { cols } = screen.get();
        return cols.length > 1 || cols[0] !== read(raw).column;
      },
      run: (raw) => {
        const { column } = read(raw);
        const { cols } = screen.get();
        if (!market.now.columns.includes(column as ColumnId) && !isParam(column ?? '')) return;
        const c = column as ColumnId;
        screen.set({ cols: cols.includes(c) ? cols.filter((x) => x !== c) : [...cols, c] });
      },
    },
    {
      ...hidden,
      id: 'markets.columnMove',
      title: 'mkt.column.left',
      when: (raw) => {
        const { column, by = 0 } = read(raw);
        const { cols } = screen.get();
        const at = cols.indexOf(column as ColumnId);
        return at >= 0 && (by < 0 ? at > 0 : at < cols.length - 1);
      },
      run: (raw) => {
        const { column, by = 0 } = read(raw);
        const cols = [...screen.get().cols];
        const at = cols.indexOf(column as ColumnId);
        const [c] = cols.splice(at, 1);
        cols.splice(Math.max(0, at + by), 0, c);
        screen.set({ cols });
      },
    },
    {
      ...hidden,
      id: 'markets.columnPeriod',
      title: 'mkt.period',
      icon: 'clock',
      checked: (raw) => read(raw).how === undefined && ofPeriod(read(raw).column ?? '', read(raw).period ?? 't') === read(raw).column,
      run: (raw) => {
        const { column = '', period = 't', how } = read(raw);
        const { cols, sort } = screen.get();
        const other = (c: string): ColumnId | undefined => ofPeriod(c, period);
        const next = cols.flatMap((c) => (how === 'beside' ? (c === column ? [c, other(c) ?? c] : [c]) : how === 'all' || c === column ? [other(c) ?? c] : [c]));
        // What the table is sorted by stays the column it was.
        const sorted = how === 'beside' || (how === undefined && sort !== column) ? sort : (other(sort) ?? sort);
        screen.set({ cols: [...new Set(next)], sort: sorted });
      },
    },
    {
      ...hidden,
      id: 'markets.columnSet',
      title: 'mkt.columns',
      checked: (raw) => deepEqual(screen.get().cols, market.now.sets[read(raw).set ?? 'overview']),
      run: (raw) => screen.set({ cols: [...(market.now.sets[read(raw).set ?? 'overview'] ?? market.now.empty.cols)] }),
    },
    {
      ...hidden,
      id: 'markets.condition',
      title: 'mkt.condition',
      icon: 'filter',
      run: (raw) => {
        const { column } = read(raw);
        const el = view()?.el;
        const at = el?.querySelector<HTMLElement>(`[data-cond="${column}"]`) ?? el?.querySelector<HTMLElement>('[data-pill="add"]');
        if (at && column && isNumber(column)) openCondition(at, column as NumberId);
      },
    },
    { ...hidden, id: 'markets.reset', title: 'mkt.reset', icon: 'x', run: () => screen.set(unfiltered(screen.get())) },
    { ...hidden, id: 'markets.export', title: 'mkt.export', icon: 'download', when: onScreener, run: exportCsv },
    {
      ...hidden,
      id: 'markets.screen',
      title: 'mkt.screens',
      checked: (raw) => {
        const { preset, id } = read(raw);
        const want = preset ? presetScreen(preset, market.now) : screens.get(id ?? '')?.data.screen;
        return want !== undefined && deepEqual({ ...screen.get() }, { ...want });
      },
      run: (raw) => {
        const { preset, id } = read(raw);
        const want = preset ? presetScreen(preset, market.now) : screens.get(id ?? '')?.data.screen;
        if (!want) return;
        const as = preset ? `preset:${preset}` : (id ?? '');
        screen.open({ ...market.now.empty, ...want }, as);
        recent.add(as);
        if (!view()?.side) commands.run('markets.view', { tab: 'screener' });
      },
    },
    {
      ...hidden,
      id: 'markets.saveScreen',
      title: 'mkt.screen.save',
      icon: 'save',
      run: async () => {
        const name = (await promptDialog({ title: t('mkt.screen.save').replace('…', ''), label: t('mkt.screen.name'), value: openedAs().own?.data.name, confirm: t('common.save') }))?.trim();
        if (name) screen.named(await screens.save(name.slice(0, 60), screen.get()));
      },
    },
    {
      ...hidden,
      id: 'markets.renameScreen',
      title: 'mkt.screen.rename',
      icon: 'pencil',
      when: (raw) => meant(raw) !== undefined,
      run: async (raw) => {
        const d = meant(raw);
        if (!d) return;
        const name = (await promptDialog({ title: t('mkt.screen.rename'), label: t('mkt.screen.name'), value: d.data.name, confirm: t('common.save') }))?.trim();
        if (name) await screens.rename(d.id, name.slice(0, 60));
      },
    },
    {
      ...hidden,
      id: 'markets.columnsMenu',
      title: 'mkt.columns',
      icon: 'cols',
      keys: ['Shift+C'],
      when: onScreener,
      run: () => {
        const at = view()?.el.querySelector<HTMLElement>('[data-pill="columns"]');
        if (at) openColumns(at);
      },
    },
    {
      ...hidden,
      id: 'markets.deleteScreen',
      title: 'mkt.screen.delete',
      icon: 'trash',
      when: (raw) => meant(raw) !== undefined,
      run: async (raw) => {
        const d = meant(raw);
        if (d && (await confirmDialog({ title: t('mkt.screen.delete'), message: t('mkt.screen.delete.ask', { name: d.data.name }), confirm: t('common.delete'), danger: true }))) await screens.remove(d.id);
      },
    },
    {
      ...hidden,
      id: 'markets.showAll',
      title: 'mkt.showAll',
      icon: 'filter',
      run: (raw) => {
        const preset = read(raw).preset ?? 'largest';
        const s = presetScreen(preset, market.now);
        const least = floor.get();
        const all = { ...s, venues: venue.get() ? [venue.get()] : [], countries: moversCountry.get() ? [moversCountry.get()] : [] };
        screen.open(least > 0 ? withCondition(all, { col: 'cap', from: least }) : all, `preset:${preset}`);
        commands.run('markets.view', { tab: 'screener' });
      },
    },
    {
      ...hidden,
      id: 'markets.copyGroup',
      title: 'mkt.copyRow',
      icon: 'copy',
      run: (raw) => {
        const { group: g } = read(raw);
        return g && writeText([groupName(g), g.count, numberText('cap', g.cap), numberText('pct', g.pct), `${g.up}/${g.down}`, numberText('turnover', g.turnover)].join('\t'));
      },
    },
    {
      ...hidden,
      id: 'markets.toHeatmap',
      title: 'mkt.toHeatmap',
      icon: 'treemap',
      run: (raw) => {
        const only = market.now.kinds.find((s) => s === read(raw).sector);
        heat.set({ only: only ?? '', group: 'sector' });
        commands.run('markets.view', { tab: 'heatmap' });
      },
    },
    { ...hidden, id: 'markets.floor', title: 'mkt.floor', checked: (raw) => floor.get() === read(raw).floor, run: (raw) => floor.set(read(raw).floor ?? 0) },
    { ...hidden, id: 'markets.venue', title: 'mkt.venue', checked: (raw) => venue.get() === read(raw).venue, run: (raw) => venue.set(read(raw).venue ?? '') },
    { ...hidden, id: 'markets.groupBy', title: 'mkt.groupBy', checked: (raw) => groupBy.get() === (raw as { by?: string } | undefined)?.by, run: (raw) => groupBy.set((raw as { by?: string } | undefined)?.by ?? 'sector') },
    {
      ...hidden,
      id: 'markets.copyList',
      title: 'mkt.copyList',
      icon: 'copy',
      run: (raw) => writeText((read(raw).rows ?? []).map((r) => (hasChart(r.symbol) ? r.symbol : rowCode(r))).join('\n')),
    },
    {
      ...hidden,
      id: 'markets.toScreener',
      title: 'heat.screener',
      icon: 'filter',
      run: (raw) => {
        const want = market.now.kinds.filter((s) => s === read(raw).sector);
        const { set } = heat.get();
        const index = read(raw).tab === 'movers' ? [] : market.now.indexIds.filter((i) => i === set);
        // The heatmap showed what the screener lists: its conditions stay.
        if (read(raw).tab !== 'movers' && set === 'screen') screen.set({ sectors: want.length > 0 ? want : screen.get().sectors });
        else {
          const { industry } = read(raw);
          const venues = read(raw).tab === 'movers' && venue.get() ? [venue.get()] : [];
          const countries = read(raw).tab === 'movers' && moversCountry.get() ? [moversCountry.get()] : [];
          screen.set({ ...unfiltered(screen.get()), sectors: want, index, venues, countries, industries: industry ? [industry] : [] });
        }
        commands.run('markets.view', { tab: 'screener' });
      },
    },
    {
      ...hidden,
      id: 'markets.heat',
      title: 'mkt.heatmap',
      checked: (raw) => {
        const now = heat.get();
        const { span, ...rest } = (raw ?? {}) as HeatArg;
        return Object.entries(rest).every(([k, v]) => now[k as keyof Heat] === v) && (span === undefined || spanOf(now) === span);
      },
      run: (raw) => heat.set(heatPart((raw ?? {}) as HeatArg)),
    },
    ...legendCommands(() => picture.canvas !== null),
    { ...hidden, id: 'markets.heatSave', title: 'heat.save', icon: 'camera', when: () => picture.canvas !== null, run: async () => saveFile(`heatmap-${new Date().toISOString().slice(0, 16)}.png`, await pictureBlob()) },
    {
      ...hidden,
      id: 'markets.heatCopy',
      title: 'heat.copy',
      icon: 'copy',
      when: () => picture.canvas !== null,
      run: async () => {
        // The promise goes in directly: Safari only allows the write inside the user's gesture.
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': pictureBlob() })]);
        toast({ title: t('heat.copied'), timeout: 2000 });
      },
    },
  ];
};
