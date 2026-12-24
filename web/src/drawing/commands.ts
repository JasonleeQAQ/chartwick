import { copyText } from '../chart/commands';
import type { ChartController } from '../chart/controller';
import { argOf, chartOf, charts, type ChartArg } from '../chart/host';
import { MAIN } from '../chart/panes';
import { commands, type Command } from '../core/commands';
import { shortSymbol } from '../core/format';
import { t } from '../core/i18n';
import { prefs } from '../core/store';
import { objectTree } from '../panels/objecttree/tree';
import type { Draft } from '../features/options/state';
import { confirmDialog, promptDialog } from '../ui/dialog';
import type { LineStyleName, Values } from '../ui/options';
import { indicatorsOf } from '../indicators/manager';
import { toast } from '../ui/toast';
import { beside, copyDrawings, cutDrawings, paste, readClip } from './clipboard';
import { moveBy, nearestSegment } from './edit';
import './icons';
import { drawingsOf, type DrawingManager, type OrderTo } from './manager';
import './ui-messages';
import { intervalModeOf, visibilityFor, type Drawing, type IntervalMode, type SyncMode } from './model';
import { chooseFile } from './pictures';
import { pictureData, takePicture } from './tools/image';
import { isSymbolTool, openSymbols, symbolKey } from './picker';
import { allTools, styleOf, tool, toolsReady, type ToolAction } from './registry';
import { session } from './session';
import { clearDefault, defaultStyle, hasUserDefault, rememberStyle, saveDefault, templates } from './templates';
import { editText } from './texteditor';

export interface DrawArg {
  tab?: string;
  to?: OrderTo;
  toPane?: string;
  mode?: IntervalMode | SyncMode;
  dash?: LineStyleName;
  size?: number;
  action?: string;
  template?: string;
  tool?: string;
  price?: number;
  time?: number;
  group?: string;
  groups?: string[];
  /** Part of the drawing that was clicked ('cell:0:2') */
  part?: string;
  /** The mouse is over a chart: a tool with one point is done there at once */
  here?: DrawingManager;
  /** Legs of an option tried out on its page */
  draft?: Draft;
  /** Place in the pane, for things that happen where the menu was opened */
  at?: { x: number; y: number };
}
type Arg = Partial<DrawArg> & ChartArg;
export type On = { c: ChartController; m: DrawingManager; ids: string[]; list: Drawing[]; d: Drawing; arg: Arg };

/** The chart a command is about: the one in its argument, the one with the selection, or the active one. */
function managerOf(raw: unknown): DrawingManager | undefined {
  if (argOf(raw).chart === undefined && session.selection.owner) return session.selection.owner;
  return drawingsOf(chartOf(raw));
}

/** The drawings a command is about: those named, or the selected ones. */
export function on(raw: unknown): On | null {
  const m = managerOf(raw);
  if (!m) return null;
  const arg = argOf<DrawArg>(raw);
  const list = m.many(arg.ids ?? m.selected);
  return list.length > 0 ? { c: m.c, m, ids: list.map((d) => d.id), list, d: list[0], arg } : null;
}

type More = Partial<Omit<Command, 'when' | 'checked' | 'run'>>;

/** A command about drawings; off while there are none. */
const about = (id: string, title: string, run: (o: On) => void | Promise<void>, more: More & { need?(o: On): boolean; on?(o: On): boolean } = {}): Command => {
  const { need, on: checked, ...rest } = more;
  return {
    id: `drawing.${id}`,
    title,
    category: 'drawing',
    // The keys are for what is selected.
    keysFor: (raw) => ((o) => o !== null && o.ids.length === o.m.selected.length && o.ids.every(o.m.isSelected))(on(raw)),
    ...rest,
    when: (raw) => {
      const o = on(raw);
      return o !== null && (!need || need(o));
    },
    checked: checked && ((raw) => {
      const o = on(raw);
      return o !== null && checked(o);
    }),
    run: (raw) => {
      const o = on(raw);
      if (o) return run(o);
    },
  };
};

/** A switch or an action that needs no drawing. */
const plain = (id: string, title: string, run: (m: DrawingManager, arg: Arg) => unknown, more: More & { need?(m: DrawingManager, arg: Arg): boolean; on?(arg: Arg): boolean } = {}): Command => {
  const { need, on: checked, ...rest } = more;
  return {
    id: `drawing.${id}`,
    title,
    category: 'drawing',
    ...rest,
    when: (raw) => {
      const m = managerOf(raw);
      return m !== undefined && (!need || need(m, argOf<DrawArg>(raw)));
    },
    checked: checked && ((raw) => checked(argOf<DrawArg>(raw))),
    run: (raw) => {
      const m = managerOf(raw);
      const done = m && run(m, argOf<DrawArg>(raw));
      if (done instanceof Promise) return done.then(() => undefined);
    },
  };
};

/** Counts what was asked for: a tool that had to be fetched does not push away the one chosen after it. */
let asked = 0;
const start = (id: string): void | Promise<void> => {
  const mine = ++asked;
  const prepare = tool(id)?.prepare;
  if (session.tool === id) session.setTool(null);
  else if (!prepare) session.setTool(id);
  else return prepare().then((ready) => void (ready && mine === asked && session.setTool(id)));
};
const editable = (d: Drawing, part?: string): boolean => Boolean(tool(d.tool)?.text ?? tool(d.tool)?.editPart?.(d, part));

/** The keys of a level or an upright line set it where the mouse is, without a click; the button gives the tool. */
const underMouse = (): Arg => ({ here: charts.all().map(drawingsOf).find((m) => m?.c.pointer.here()?.area === 'pane') });

const toolCommands = (): Command[] =>
  allTools().filter((d) => !d.hidden).map((d) =>
    plain(`tool.${d.id}`, d.title, (_m, { here }) => (here ? (toolsReady([d.id])?.then(() => here.interact.placeHere(d.id)) ?? here.interact.placeHere(d.id)) : start(d.id)), {
      icon: d.icon,
      keys: d.keys,
      keysArg: d.points === 1 && d.text !== 'body' ? underMouse : undefined,
      on: () => session.tool === d.id,
    }),
  );

const indicatorsShown = (m: DrawingManager | undefined): boolean => (m && indicatorsOf(m.c)?.list().some((i) => i.visible)) ?? false;

/** Positions and orders on the charts, where there is paper trading */
const TRADING = 'paper.hide';
const tradingShown = (): boolean => commands.enabled(TRADING) && !commands.get(TRADING)?.checked?.();

const modeCommands: Command[] = [
  plain('cursor', 'dr.cursor', () => {
    asked++;
    session.setTool(null);
  }, { icon: 'draw-cursor', on: () => session.tool === null }),
  plain('eraser', 'dr.eraser', () => start('eraser'), { icon: 'draw-eraser', on: () => session.tool === 'eraser' }),
  plain('zoom', 'dr.zoom', () => start('zoom'), { icon: 'draw-zoom', on: () => session.tool === 'zoom' }),
  plain('zoomBack', 'dr.zoomBack', (m) => m.interact.zoom.back(), { icon: 'zoom-out', need: (m) => m.interact.zoom.canGoBack }),
  plain('magnet', 'dr.magnet', () => (session.magnet = session.magnet === 'off' ? session.magnetKind : 'off'), { icon: 'magnet', on: () => session.magnet !== 'off' }),
  ...(['weak', 'strong'] as const).map((k) =>
    plain(`magnet.${k}`, `dr.magnet.${k}`, () => (session.magnet = session.magnet === k ? 'off' : k), { icon: k === 'weak' ? 'magnet' : 'magnet-strong', on: () => session.magnet === k }),
  ),
  plain('magnet.plots', 'dr.magnet.plots', () => (session.magnetPlots = !session.magnetPlots), { icon: 'indicators', on: () => session.magnetPlots }),
  plain('keep', 'dr.keep', () => (session.keep = !session.keep), { icon: 'draw-keep', on: () => session.keep }),
  plain('lockAll', 'dr.lockAll', () => (session.lockAll = !session.lockAll), { icon: 'lock', on: () => session.lockAll }),
  plain('hideAll', 'dr.hideAll', () => (session.hideAll = !session.hideAll), { icon: 'eye-off', keys: ['Mod+Alt+H'], on: () => session.hideAll }),
  plain('hideBoth', 'dr.hide.both', (m) => {
    // All end up the same, also when only some of them were hidden before.
    const hide = !session.hideAll || indicatorsShown(m) || tradingShown();
    if (indicatorsShown(m) === hide && commands.enabled('indicator.hideAll', { chart: m.c })) commands.run('indicator.hideAll', { chart: m.c });
    if (commands.enabled(TRADING) && tradingShown() === hide) commands.run(TRADING);
    session.hideAll = hide;
  }, { icon: 'eye-off', on: (arg) => session.hideAll && !indicatorsShown(managerOf(arg)) && !tradingShown() }),
  plain('favorite', 'dr.favorite.add', (_m, { tool: id }) => id && session.toggleFavorite(id), { icon: 'star', hidden: true, on: ({ tool: id }) => Boolean(id && session.isFavorite(id)) }),
  plain('favbar', 'dr.favbar.show', () => prefs.set('drawing.favbar', !prefs.get('drawing.favbar', true)), {
    icon: 'star',
    need: () => session.favorites().length > 0,
    on: () => prefs.get('drawing.favbar', true),
  }),
  plain('favbar.home', 'dr.favbar.home', () => prefs.set('drawing.favbarPos', undefined), { icon: 'refresh', hidden: true, need: () => prefs.get('drawing.favbarPos', null) !== null }),
  plain('cancel', 'dr.cancel', (m) => m.interact.escape(), { keys: ['Escape'], hidden: true, need: (m) => m.interact.busy }),
  plain('finish', 'dr.finish', (m) => m.interact.creator.finishPath(), { keys: ['Enter'], hidden: true, need: (m) => m.interact.creator.canFinish }),
];

/** Removes everything on the chart, with a way back in the message. */
function removeAll(m: DrawingManager): void {
  const list = m.removable();
  const n = list.length;
  m.remove(list.map((d) => d.id), { label: 'dr.removeAll' });
  toast({ title: n === 1 ? t('dr.removedOne') : t('dr.removed', { n }), body: t('dr.removed.undo'), onClick: () => commands.run('edit.undo') });
}

/** A line where a menu was opened: a level at its price, an upright one at its time. What is missing does not matter to the line. */
function placeLine(m: DrawingManager, { tool: id, price, time, pane = MAIN }: Arg): void {
  const ctx = m.context(pane);
  const last = m.c.data.last?.time;
  if (!ctx || !id || last === undefined) return;
  const d = { ...m.blank(id, pane), points: [{ t: time ?? last, p: price ?? ctx.p(ctx.h / 2) }], createdAt: Date.now() };
  // One that is made while all are hidden would not be seen.
  if (session.hideAll) session.hideAll = false;
  m.add([d]);
  m.select([d.id]);
}

/** Not in a panel, whose text or rows the key is for. */
const onChart = (): boolean => {
  const at = document.activeElement;
  return !at || at === document.body || at.closest('.grid, .topbar, [role=toolbar]') !== null;
};

/** The legs of the page of the options, on the chart of their symbol */
async function placeLegs(m: DrawingManager, { draft }: Arg): Promise<void> {
  if (!draft) return;
  const [{ fromPayoff }, { askBills }] = await Promise.all([import('./tools/option-handover'), import('../features/options/bills'), toolsReady(['option'])]);
  const bills = await askBills();
  commands.run('markets.close');
  if (m.c.symbol !== draft.symbol) charts.host?.setSymbol(draft.symbol, m.c);
  if (session.hideAll) session.hideAll = false;
  m.arrival.when(
    () => {
      if (!fromPayoff(m, draft, bills)) return void toast({ title: t('dr.opt.notDrawn'), kind: 'error' });
      const ctx = m.context();
      const d = m.many(m.selected)[0];
      // A chart that was scrolled back shows its place.
      if (ctx && d && (ctx.x(d.points[0].t) > ctx.w * 0.9 || ctx.x(d.points[0].t) < 0)) commands.run('drawing.goTo', { chart: m.c, ids: [d.id] });
    },
    (symbol) => toast({ title: t('dr.paste.lost', { symbol: shortSymbol(symbol) }), kind: 'error' }),
  );
}

const listCommands: Command[] = [
  plain('option.legs', 'dr.opt.show', placeLegs, { icon: 'draw-option', hidden: true, need: (_m, { draft }) => Boolean(draft?.legs.some((l) => l.kind !== 'asset')) }),
  plain('place', 'dr.place', placeLine, { hidden: true, need: (m, a) => m.c.data.length > 0 && (a.tool === 'vline' ? a.time : a.price) !== undefined }),
  // Also with none to select: the key would mark all text of the page.
  plain('selectAll', 'dr.selectAll', (m) => m.select(m.list().filter(m.isShown).map((d) => d.id)), { keys: ['Mod+A'], keysWhen: onChart }),
  plain('removeAll', 'dr.removeAll', removeAll, { icon: 'trash', need: (m) => m.removable().length > 0 }),
  plain('keepLocked', 'dr.keepLocked', () => (session.keepLocked = !session.keepLocked), { icon: 'lock', on: () => session.keepLocked }),
  plain(
    'removeBoth',
    'dr.removeBoth',
    (m) => {
      m.c.undo.group(t('dr.removeBoth'), () => {
        m.remove(m.list().map((d) => d.id));
        commands.run('indicator.removeAll', { chart: m.c });
      });
    },
    { icon: 'trash', need: (m) => m.removable().length > 0 && commands.enabled('indicator.removeAll', { chart: m.c }) },
  ),
  plain('showHidden', 'dr.showHidden', (m) => {
    if (session.hideAll) session.hideAll = false;
    m.setHidden(m.list().filter((d) => d.hidden).map((d) => d.id), false);
  }, { icon: 'eye', need: (m) => session.hideAll || m.list().some((d) => d.hidden) }),
  plain('paste', 'dr.paste', (_m, arg) => {
    // Onto the chart in use, not the one whose drawings are still chosen.
    const m = drawingsOf(chartOf(arg));
    const clip = readClip();
    if (m && clip) paste(m, clip);
  }, { icon: 'paste', keys: ['Mod+V'], need: () => readClip() !== null }),
];

const patch = (o: On, style: Values): void => o.m.setStyle(o.ids, style);
const has = (o: On, key: string): boolean => o.list.some((d) => key in styleOf<Values>(d));
const every = (o: On, fn: (d: Drawing) => boolean): boolean => o.list.every(fn);

/** Tools and their counterparts that are fixed to the screen. */
const PINNED: Record<string, string> = { text: 'anchoredtext', note: 'anchorednote', table: 'anchoredtable' };
const FREE = Object.fromEntries(Object.entries(PINNED).map(([a, b]) => [b, a]));
export const canPin = (toolId: string): boolean => toolId in PINNED || toolId in FREE;

function togglePin({ m, d }: On): void {
  const ctx = m.context(d.pane);
  const to = PINNED[d.tool] ?? FREE[d.tool];
  if (!ctx || !to) return;
  const points = d.points.map((p) =>
    PINNED[d.tool] ? { t: Math.max(0.02, Math.min(0.95, ctx.x(p.t) / ctx.w)), p: Math.max(0.02, Math.min(0.95, ctx.y(p.p) / ctx.h)) } : { t: ctx.t(p.t * ctx.w), p: ctx.p(p.p * ctx.h) },
  );
  m.update([d.id], 'dr.pin', (x) => ({ ...x, tool: to, points }));
}

const findAction = (list: ToolAction[], id: string): ToolAction | undefined => {
  for (const a of list) {
    const hit = a.id === id ? a : a.submenu && findAction(a.submenu, id);
    if (hit) return hit;
  }
  return undefined;
};

function applyAction({ m, ids, arg }: On): void {
  m.update(ids, 'dr.do.style', (d) => {
    const ctx = m.context(d.pane);
    const act = findAction(tool(d.tool)?.menu?.(d, arg.part) ?? [], arg.action ?? '');
    const change = ctx && act?.apply?.(d, ctx);
    return change ? { ...d, ...change } : null;
  });
}

const nudge = (key: string, bars: number, steps: number): Command =>
  about(
    `nudge.${key.toLowerCase()}`,
    'dr.nudge',
    ({ m, c, ids }) =>
      m.update(
        ids,
        'dr.do.move',
        (d) => {
          const ctx = m.context(d.pane);
          if (!ctx || d.locked || session.lockAll) return null;
          if (steps === 0) return moveBy(d, bars, 0, ctx);
          if (tool(d.tool)?.screen) return moveBy(d, 0, -steps, ctx);
          // One tick, or one pixel where the pane has no ticks or a tick cannot be seen.
          const pixel = Math.abs(ctx.p(ctx.h / 2) - ctx.p(ctx.h / 2 + 1));
          const step = d.pane === MAIN ? Math.max(c.tick(), c.roundToTick(pixel)) : pixel;
          return { ...d, points: d.points.map((a) => ({ t: a.t, p: d.pane === MAIN ? c.roundToTick(a.p + steps * step) : a.p + steps * step })) };
        },
        'nudge',
      ),
    { keys: [key], hidden: true, need: (o) => o.list.some((d) => !d.locked) && !session.lockAll },
  );

const objectCommands: Command[] = [
  about('open', 'dr.settings', (o) => {
    // Of a level only what is written there; a double click on its line is about the drawing.
    if (tool(o.d.tool)?.text === 'body' || (!o.arg.part?.startsWith('level:') && tool(o.d.tool)?.editPart?.(o.d, o.arg.part))) commands.run('drawing.text', { chart: o.c, ids: o.ids, part: o.arg.part });
    else commands.run('drawing.settings', { chart: o.c, ids: o.ids });
  }, { hidden: true }),
  about('settings', 'dr.settings', async ({ m, ids, arg }) => (await import('./settings')).openDrawingSettings(m, ids, arg.tab), { icon: 'settings' }),
  about('text', 'dr.text.edit', ({ m, d, arg }) => {
    m.select([d.id]);
    editText(m, d, false, arg.part);
  }, { icon: 'text-color', need: (o) => o.list.length === 1 && editable(o.d, o.arg.part) && !o.d.locked && o.m.isShown(o.d) }),
  about('clone', 'dr.clone', ({ m, c, ids }) => {
    m.clone(ids, (d) => {
      const ctx = m.context(d.pane);
      return ctx ? beside(d, ctx, (p) => (d.pane === MAIN ? c.roundToTick(p) : p)) : d;
    });
  }, { icon: 'copy' }),
  about('copy', 'dr.copy', ({ m, ids, arg }) => copyDrawings(m, ids, arg.group), { icon: 'copy', keys: ['Mod+C'] }),
  about('cut', 'dr.cut', ({ m, ids, arg }) => cutDrawings(m, ids, arg.group), { icon: 'cut', keys: ['Mod+X'], need: ({ m, list }) => m.removable(list).length > 0 }),
  about('lock', 'dr.lock', (o) => o.m.setLocked(o.ids, !every(o, (d) => Boolean(d.locked))), { icon: 'lock', on: (o) => every(o, (d) => Boolean(d.locked)) }),
  about('hide', 'dr.hide', (o) => o.m.setHidden(o.ids, !every(o, (d) => Boolean(d.hidden))), { icon: 'eye-off' }),
  about('remove', 'dr.remove', ({ m, ids }) => m.remove(ids), { icon: 'trash', keys: ['Delete', 'Backspace'], need: ({ m, list }) => m.removable(list).length > 0 }),
  about('order', 'dr.order', ({ m, ids, arg }) => m.order(ids, arg.to ?? 'front'), { hidden: true, need: ({ m, ids, arg }) => !arg.to || ids.some((id) => m.canOrder(id, arg.to ?? 'front')) }),
  about('intervals', 'dr.intervals', ({ m, c, ids, arg }) => m.setVisibility(ids, visibilityFor((arg.mode ?? 'all') as IntervalMode, c.tf)), {
    hidden: true,
    on: (o) => every(o, (d) => intervalModeOf(d.visibility, o.c.tf) === o.arg.mode),
  }),
  about('sync', 'dr.sync', ({ m, ids, arg }) => m.setSync(ids, (arg.mode ?? 'none') as SyncMode), {
    hidden: true,
    on: (o) => every(o, (d) => (d.sync ?? 'none') === o.arg.mode),
  }),
  about('dash', 'dr.lineStyle', (o) => patch(o, { dash: o.arg.dash ?? 'solid' }), { hidden: true, need: (o) => has(o, 'dash'), on: (o) => every(o, (d) => styleOf(d).dash === o.arg.dash) }),
  about('fontSize', 'dr.fontSizes', (o) => patch(o, { fontSize: o.arg.size ?? 14 }), { hidden: true, need: (o) => has(o, 'fontSize'), on: (o) => every(o, (d) => styleOf(d).fontSize === o.arg.size) }),
  ...(['extendL', 'extendR', 'extendT', 'extendB'] as const).map((k) =>
    about(k, `dr.${k}`, (o) => patch(o, { [k]: !styleOf<Values>(o.d)[k] }), { hidden: true, need: (o) => has(o, k), on: (o) => every(o, (d) => styleOf<Values>(d)[k] === true) }),
  ),
  about('movePane', 'dr.movePane', ({ m, ids, arg }) => m.movePane(ids, arg.toPane ?? MAIN), { hidden: true, need: (o) => every(o, (d) => !tool(d.tool)?.screen && !(tool(d.tool)?.mainOnly && o.arg.toPane !== MAIN)) }),
  about('goTo', 'dr.goTo', async ({ c, m, d }) => {
    m.select([d.id]);
    const from = Math.min(...d.points.map((p) => p.t));
    const { last } = c.data;
    // Its middle may lie in the future, where there is nothing to load.
    const mid = (from + Math.max(...d.points.map((p) => p.t))) / 2;
    await c.goTo(last ? Math.min(mid, last.time) : mid);
  }, { icon: 'locate', need: ({ d }) => !tool(d.tool)?.screen }),
  about('pin', 'dr.pin', togglePin, { hidden: true, need: (o) => o.list.length === 1 && canPin(o.d.tool), on: ({ d }) => d.tool in FREE }),
  about('copyPrice', 'dr.copyPrice', ({ m, d }) => copyText((m.context(d.pane)?.price(d.points[0].p) ?? '').replace(/,/g, '')), { icon: 'copy', hidden: true }),
  about('copyStats', 'dr.copyStats', ({ m, d }) => copyText(statsOf(m, d).join('\n')), { icon: 'copy', hidden: true, need: ({ m, d }) => statsOf(m, d).length > 0 }),
  about('action', 'dr.action', applyAction, { hidden: true }),
  about('addPoint', 'dr.point.add', ({ m, d, arg }) => {
    const ctx = m.context(d.pane);
    const { at } = arg;
    if (!ctx || !at) return;
    const i = nearestSegment(d, at, ctx);
    const p = m.interact.snap(d.pane, ctx, false, false).anchor(at, false);
    m.update([d.id], 'dr.do.points', (x) => ({ ...x, points: [...x.points.slice(0, i + 1), p, ...x.points.slice(i + 1)] }));
  }, { icon: 'plus', hidden: true, need: ({ d, arg }) => tool(d.tool)?.points === 'path' && arg.at !== undefined }),
  about('removePoint', 'dr.point.remove', ({ m, d, arg }) => {
    const i = pointAt(m, d, arg.at);
    m.update([d.id], 'dr.do.points', (x) => ({ ...x, points: x.points.filter((_, k) => k !== i) }));
  }, { icon: 'minus', hidden: true, need: ({ m, d, arg }) => tool(d.tool)?.points === 'path' && d.points.length > 2 && pointAt(m, d, arg.at) >= 0 }),
  about('group', 'dr.makeGroup', ({ m, ids, arg }) => void m.group(arg.groups ? ids.filter((id) => !inGroups(m, arg.groups ?? [], id)) : ids, arg.groups), { icon: 'group', keys: ['Mod+G'] }),
  about('leaveGroup', 'dr.leaveGroup', ({ m, ids }) => m.setGroup(ids, undefined), { icon: 'ungroup', hidden: true, need: (o) => o.list.some((d) => d.group) }),
  about('anchorAgain', 'dr.anchorAgain', ({ m, d }) => m.interact.creator.again(d), { icon: 'locate', hidden: true, need: ({ d, list }) => list.length === 1 && Boolean(tool(d.tool)?.reanchor) && !d.locked }),
  about('asScript', 'dr.asScript', async ({ d }) => {
    const { vwapScript } = await import('./tools/avwap-script');
    const name = t('tool.avwap');
    commands.run('pine.open', { name, source: vwapScript(d, name) });
  }, { icon: 'code', hidden: true, need: ({ d, list }) => list.length === 1 && d.tool === 'avwap' }),
  about('payoff', 'dr.opt.payoff', async ({ m, d }) => (await import('./tools/option-handover')).toPayoff(m, d), {
    icon: 'options',
    hidden: true,
    // What is over cannot be tried out any more.
    need: ({ d, list }) => list.length === 1 && d.tool === 'option' && Math.max(...d.points.slice(1).map((p) => p.t)) > Date.now() / 1000,
  }),
  about('replaceImage', 'dr.image.replace', async ({ m, d }) => {
    const file = await chooseFile();
    if (!file || !(await takePicture(file))) return;
    m.update([d.id], 'dr.do.image', (x) => ({ ...x, data: { ...x.data, ...pictureData() } }));
  }, { icon: 'draw-image', hidden: true, need: ({ d, list }) => list.length === 1 && d.tool === 'image' }),
  about('symbol', 'dr.sym.change', ({ c, m, d, arg }) => {
    if (!isSymbolTool(d.tool)) return;
    const r = c.panes.rect(d.pane);
    const root = c.root.getBoundingClientRect();
    const ctx = m.context(d.pane);
    const at = arg.at ?? (ctx ? { x: ctx.x(d.points[0].t), y: ctx.y(d.points[0].p) } : { x: 0, y: 0 });
    openSymbols({ x: root.left + (r?.left ?? 0) + at.x, y: root.top + (r?.top ?? 0) + at.y }, { only: d.tool, pick: (tool, value) => m.setStyle([d.id], { [symbolKey(tool)]: value }) });
  }, { icon: 'draw-emoji', hidden: true, need: (o) => o.list.length === 1 && isSymbolTool(o.d.tool) }),
  plain('ungroup', 'dr.ungroup', (m, { group }) => group && m.ungroup(group), { icon: 'ungroup', hidden: true, need: (_m, { group }) => Boolean(group) }),
  plain('rename', 'dr.rename', async (m, { ids, group }) => {
    const d = m.get(ids?.[0] ?? '');
    const value = group ? m.groups().find((g) => g.id === group)?.name : d && m.nameOf(d);
    if (value === undefined || objectTree.rename?.(group ?? d?.id ?? '')) return;
    const name = await promptDialog({ title: t('dr.rename.title'), label: t('dr.name'), value });
    if (name === null) return;
    if (group) m.editGroup(group, { name: name.trim() || value });
    else if (d) m.rename(d.id, name === m.nameOf({ ...d, name: undefined }) ? '' : name);
  }, { icon: 'pencil', hidden: true }),
];

const inGroups = (m: DrawingManager, groups: readonly string[], id: string): boolean => groups.some((g) => m.members(g).some((d) => d.id === id));

function pointAt(m: DrawingManager, d: Drawing, at: { x: number; y: number } | undefined): number {
  const ctx = m.context(d.pane);
  if (!ctx || !at) return -1;
  return d.points.findIndex((p) => Math.hypot(ctx.x(p.t) - at.x, ctx.y(p.p) - at.y) < 12);
}

function statsOf(m: DrawingManager, d: Drawing): string[] {
  const ctx = m.context(d.pane);
  return ctx ? (tool(d.tool)?.stats?.(d, ctx) ?? []) : [];
}

const sameTool = (o: On): boolean => every(o, (d) => d.tool === o.d.tool);
const setWhole = (o: On, style: Values): void => {
  o.m.update(o.ids, 'dr.template', (d) => ({ ...d, style }));
  const d = o.m.get(o.d.id);
  if (d) rememberStyle(d);
};

const templateCommands: Command[] = [
  about('template.save', 'dr.template.save', async ({ d }) => {
    const name = (await promptDialog({ title: t('dr.template.save').replace('…', ''), label: t('dr.template.name') }))?.trim();
    if (!name) return;
    await templates.save(d, name);
    toast({ title: t('dr.template.saved', { name }), timeout: 2500 });
  }, { icon: 'save', need: (o) => o.list.length === 1 }),
  about('template.apply', 'dr.template', (o) => {
    const found = templates.get(o.arg.template ?? '');
    if (found) setWhole(o, { ...found.data.style });
  }, { hidden: true, need: sameTool }),
  about('template.reset', 'dr.template.reset', (o) => setWhole(o, {}), { icon: 'refresh', need: sameTool }),
  about('template.saveDefault', 'dr.template.saveDefault', ({ d }) => saveDefault(d), { hidden: true, need: (o) => o.list.length === 1 }),
  about('template.clearDefault', 'dr.template.clearDefault', ({ d }) => clearDefault(d.tool), { hidden: true, need: (o) => sameTool(o) && hasUserDefault(o.d.tool) }),
  plain('template.delete', 'dr.template.delete', async (_m, { template }) => {
    const found = templates.get(template ?? '');
    if (found && (await confirmDialog({ title: t('dr.template.delete'), message: found.data.name, confirm: t('dr.remove'), danger: true }))) await templates.remove(found.id);
  }, { hidden: true }),
];

/** Registered before the chart's own commands, so that keys act on a selected drawing first. */
export const drawingCommands = (): Command[] => [
  ...modeCommands,
  ...toolCommands(),
  ...objectCommands,
  ...listCommands,
  ...templateCommands,
  nudge('Left', -1, 0),
  nudge('Right', 1, 0),
  nudge('Up', 0, 1),
  nudge('Down', 0, -1),
];

/** Style new drawings of a tool will get, for buttons that show it */
export const nextStyle = (id: string): Values => ({ ...tool(id)?.defaults, ...defaultStyle(id) });
