import { argOf, chartOf } from '../chart/host';
import type { ChartController } from '../chart/controller';
import { dateStart } from '../chart/events/marks';
import { getEvents } from '../chart/events/source';
import { commands } from '../core/commands';
import { contextMenus, type ContextEntry } from '../core/contextmenu';
import type { Unsub } from '../core/events';
import { shortSymbol } from '../core/format';
import { t } from '../core/i18n';
import { formatDate } from '../core/time';
import { alerts } from '../panels/alerts/service';
import { confirmDialog } from '../ui/dialog';
import { toast } from '../ui/toast';
import { books, type Change } from './book';
import { drawingEvents, allManagers, drawingsOf, type DrawingManager } from './manager';
import type { Drawing } from './model';
import { toolsReady } from './registry';
import { allDue, DAY, dueOf, lastTurn, leftAlone, ratioOf, splitsAmong, turned, turnedBack, type Due, type Split } from './split-model';
import './split-messages';

/**
 * A stock splits: its bars are of the shares after it at once, what was drawn is not. Nothing is turned unasked. The chart
 * asks once, and the menus of the chart and of a drawing have it as well, with the way back.
 */

const ASK_AGAIN = 6 * 3600_000;
const AFTER_ERROR = 10 * 60_000;
/** How long a drawing's menu offers the prices before */
const BACK_DAYS = 90;

const known = new Map<string, { list: Split[]; next: number }>();
const asking = new Set<string>();

/** Every drawing on the symbol of a chart, also of the layout's other charts */
const itemsOf = (m: DrawingManager): Drawing[] => (['none', 'global'] as const).flatMap((sync) => Array.from(books.get(m.docOf({ sync }))?.items.values() ?? []));
const splitsOf = (m: DrawingManager): readonly Split[] => known.get(m.c.symbol)?.list ?? [];
/** Not in the middle of a drag, nor while the bars are those of another symbol or of a replay */
const settled = (c: ChartController): boolean => !c.gone && !c.replay && c.data.length > 0;
const dueOn = (m: DrawingManager): Due[] => (settled(m.c) ? allDue(itemsOf(m), splitsOf(m), m.c.data.bars) : []);
/** What a menu offers for these drawings, also when they were to be left */
const dueAmong = (m: DrawingManager, list: readonly Drawing[]): Due[] => (settled(m.c) ? list.map((d) => dueOf(d, splitsOf(m), m.c.data.bars, true)).filter((x) => x !== null && (x.sure || x.seen)) as Due[] : []);

/** The splits of the symbol, once in some hours; only for a chart somebody has drawn on. */
async function learn(m: DrawingManager): Promise<void> {
  const { symbol } = m.c;
  if (asking.has(symbol) || (known.get(symbol)?.next ?? 0) > Date.now() || !itemsOf(m).some((d) => d.pane === 'main')) return;
  asking.add(symbol);
  try {
    const res = await getEvents(symbol, AbortSignal.timeout(30_000));
    if (m.c.gone || m.c.symbol !== symbol) return;
    const zone = m.c.info?.timezone ?? m.c.zone();
    const list = splitsAmong(res.events ?? [], (date) => dateStart(date, zone), Date.now() / 1000);
    known.set(symbol, { list, next: Date.now() + (res.status === 'unavailable' ? AFTER_ERROR : ASK_AGAIN) });
  } catch {
    // The menus go without; a chart is no place to say that a source did not answer about something nobody asked for.
    known.set(symbol, { list: known.get(symbol)?.list ?? [], next: Date.now() + AFTER_ERROR });
  } finally {
    asking.delete(symbol);
  }
}

/** One undoable step for drawings of either document; those that have changed meanwhile are looked up as they are now. */
function change(m: DrawingManager, list: ReadonlyArray<{ d: Drawing; next: Drawing }>, label: string): void {
  books.commit(list.map(({ d, next }): Change => ({ doc: m.docOf(d), id: d.id, before: d, after: next })), { stack: m.c.undo, label: t(label) });
}

const ratios = (list: readonly Due[]): string => [...new Map(list.flatMap((x) => x.splits).sort((a, b) => a.at - b.at).map((x) => [x.at, ratioOf(x)])).values()].join(', ');

async function convert(m: DrawingManager, find: () => Due[]): Promise<void> {
  try {
    await toolsReady(find().map((x) => x.d.tool));
  } catch {
    return void toast({ title: t('dr.split.failed'), kind: 'error' });
  }
  // As they are by now: another device, or another chart, may have turned them.
  const list = find();
  if (list.length === 0) return;
  change(m, list.map((x) => ({ d: x.d, next: turned(x, Date.now() / 1000) })), 'dr.do.split');
  const stack = m.c.undo;
  const step = stack.last;
  const ids = list.map((x) => x.d.id);
  const vars = { n: list.length, ratio: ratios(list) };
  toast({
    title: list.length === 1 ? t('dr.split.doneOne', vars) : t('dr.split.done', vars),
    body: t('dr.split.alerts'),
    timeout: 15_000,
    actions: [{ label: t('cmd.undo'), run: () => (stack.last === step ? stack.undo() : back(m, ids)) }],
  });
}

function back(m: DrawingManager, ids: readonly string[]): void {
  change(m, itemsOf(m).filter((d) => ids.includes(d.id)).flatMap((d) => ((next) => (next ? [{ d, next }] : []))(turnedBack(d))), 'dr.do.splitBack');
}

/** Whether an alert that is on waits at one of these drawings. */
const awaited = (ids: Iterable<string>): boolean => {
  const of = new Set(ids);
  return alerts.list.some((a) => a.enabled && a.conditions.some((c) => [c.right, c.right2].some((o) => o?.type === 'drawing' && o.drawing?.id !== undefined && of.has(o.drawing.id))));
};

// --- The question --------------------------------------------------------------------

/** What was asked about on this page: symbol and day of the split. Closed without an answer it comes again with the symbol or the next page. */
const asked = new Set<string>();
/** The questions on the screen, one for a symbol however many charts show it */
const open = new Map<string, { m: DrawingManager; n: number; waits: boolean; close(): void }>();

const placeOf = (m: DrawingManager): string => m.docOf({});
const keyOf = (m: DrawingManager, x: Due): string => `${placeOf(m)}|${x.splits.at(-1)?.at}`;
function shut(place: string): void {
  open.get(place)?.close();
  open.delete(place);
}

function ask(m: DrawingManager): void {
  // Another symbol is on that chart now. Back on this one, it is asked again.
  for (const [place, o] of open) {
    if (!o.m.c.gone && placeOf(o.m) === place) continue;
    shut(place);
    for (const key of asked) if (key.startsWith(`${place}|`)) asked.delete(key);
  }
  const place = placeOf(m);
  const due = dueOn(m);
  const { n: before = 0, waits: told = false } = open.get(place) ?? {};
  // The alerts may be known only after the drawings.
  const news = before > 0 && !told && awaited(due.map((x) => x.d.id));
  if (before > 0 && due.length === before && !news) return;
  // Fewer: somebody has answered elsewhere. More: another document has come.
  shut(place);
  const list = (due.length > before || news) && before > 0 ? due : due.filter((x) => !asked.has(keyOf(m, x)));
  if (list.length === 0) return;
  const one = list.length === 1;
  list.forEach((x) => asked.add(keyOf(m, x)));
  const last = Math.max(...list.flatMap((x) => x.splits.map((s) => s.at)));
  const ids = new Set(list.map((x) => x.d.id));
  const find = (): Due[] => dueOn(m).filter((x) => ids.has(x.d.id));
  const here = (fn: () => void) => () => {
    open.delete(place);
    if (!m.c.gone && placeOf(m) === place) fn();
  };
  const waits = awaited(ids);
  const question = t(one ? 'dr.split.askOne' : 'dr.split.ask', { n: list.length, date: formatDate(last, { zone: m.c.info?.timezone ?? m.c.zone() }) });
  const close = toast({
    title: t('dr.split.title', { name: shortSymbol(m.c.symbol), ratio: ratios(list) }),
    body: waits ? `${question} ${t(one ? 'dr.split.waitsOne' : 'dr.split.waits')}` : question,
    timeout: 0,
    actions: [
      { label: t('dr.split.yes'), run: here(() => void convert(m, find)) },
      { label: t(one ? 'dr.split.noOne' : 'dr.split.no'), run: here(() => change(m, find().map((x) => ({ d: x.d, next: leftAlone(x) })), 'dr.do.splitLeave')) },
    ],
  });
  open.set(place, { m, n: list.length, waits, close });
}

// --- Commands and menus --------------------------------------------------------------

type Arg = { chart?: ChartController; ids?: string[] };
const managerOf = (raw: unknown): DrawingManager | undefined => drawingsOf(chartOf(raw));

/** Of the named drawings, or of all that are to be asked about */
function meant(raw: unknown): { m: DrawingManager; find: () => Due[] } | null {
  const m = managerOf(raw);
  const { ids } = argOf<Arg>(raw);
  return m ? { m, find: () => (ids ? dueAmong(m, m.many(ids)) : dueOn(m)) } : null;
}

const recent = (d: Drawing): boolean => (lastTurn(d)?.on ?? 0) > Date.now() / 1000 - BACK_DAYS * DAY;

/** Entries for these drawings */
export function splitItems(m: DrawingManager, list: readonly Drawing[]): ContextEntry[] {
  const arg = { chart: m.c, ids: list.map((d) => d.id) };
  const due = dueAmong(m, list);
  const last = list.length > 0 && list.every(recent) ? lastTurn(list[0]) : undefined;
  return [
    ...(due.length > 0 ? [{ command: 'drawing.split', arg, label: 'dr.split.one', vars: { ratio: ratios(due) } }] : []),
    ...(last ? [{ command: 'drawing.splitBack', arg, label: 'dr.split.backOf', vars: { ratio: ratioOf(last) } }] : []),
  ];
}

export function registerSplits(): Unsub {
  let timer = 0;
  const look = (): void => {
    if (timer) return;
    timer = window.setTimeout(() => {
      timer = 0;
      for (const m of allManagers()) {
        if (!settled(m.c)) continue;
        void learn(m).then(() => !m.c.gone && settled(m.c) && ask(m));
      }
    }, 800);
  };
  const off = [
    // Tells of every change of the documents, of another symbol and of other bars.
    drawingEvents.on('left', look),
    alerts.events.on('changed', look),
    commands.register([
      {
        id: 'drawing.split',
        title: 'dr.split.cmd',
        category: 'drawing',
        icon: 'swap',
        when: (raw) => (meant(raw)?.find().length ?? 0) > 0,
        run: (raw) => {
          const x = meant(raw);
          if (x) return convert(x.m, x.find);
        },
      },
      {
        id: 'drawing.splitBack',
        title: 'dr.split.back',
        category: 'drawing',
        icon: 'undo',
        hidden: true,
        when: (raw) => managerOf(raw)?.many(argOf<Arg>(raw).ids ?? []).some((d) => lastTurn(d)) ?? false,
        run: async (raw) => {
          const m = managerOf(raw);
          const list = m?.many(argOf<Arg>(raw).ids ?? []) ?? [];
          const last = list.map(lastTurn).find((x) => x);
          if (!m || !last) return;
          if (awaited(list.map((d) => d.id)) && !(await confirmDialog({ title: t('dr.split.backOf', { ratio: ratioOf(last) }), message: t('dr.split.backWaits'), confirm: t('dr.split.backYes') }))) return;
          await toolsReady(list.map((d) => d.tool));
          back(m, list.map((d) => d.id));
        },
      },
    ]),
    contextMenus.register(['chart.empty', 'chart.series'], (x) => {
      const m = drawingsOf(x.chart);
      const due = m ? dueOn(m) : [];
      return due.length > 0 ? [{ id: 'clipboard', order: 40, items: [{ command: 'drawing.split', arg: { chart: x.chart }, label: due.length === 1 ? 'dr.split.one' : 'dr.split.some', vars: { n: due.length, ratio: ratios(due) } }] }] : [];
    }, { order: 20 }),
    contextMenus.register(['drawing', 'drawings'], (x) => {
      const m = drawingsOf(x.chart);
      const items = m ? splitItems(m, m.many(x.ids ?? [])) : [];
      return items.length > 0 ? [{ id: 'tool', order: 35, items }] : [];
    }, { order: 20 }),
    () => window.clearTimeout(timer),
    () => {
      for (const place of [...open.keys()]) shut(place);
      known.clear();
      asked.clear();
    },
  ];
  look();
  return () => off.forEach((f) => f());
}
