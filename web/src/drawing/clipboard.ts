import { toast } from '../ui/toast';
import { shortSymbol } from '../core/format';
import { t } from '../core/i18n';
import { MAIN } from '../chart/panes';
import type { GeoCtx } from './context';
import { moveBy } from './edit';
import type { DrawingManager } from './manager';
import { newId, normalizeDoc, normalizeDrawing, type Drawing, type DrawingGroup } from './model';
import { tool, toolsReady } from './registry';

const KEY = 'chartwick.drawings';
/** Marks our text on the system clipboard */
const TAG = 'chartwick-drawings';
/** Such a mark, whatever the program is called that has written it: it may be made from this one. */
const MARK = /^[a-z]{1,30}-drawings$/;

export interface Clip {
  type: typeof TAG;
  v: 1;
  symbol: string;
  items: Drawing[];
  /** Groups that were taken as a whole; versions before 0.7 leave them out and paste the drawings alone */
  groups?: DrawingGroup[];
}

/** What the browser would not keep, for want of room or of permission */
let own: Clip | null = null;

const MOST_GROUPS = 200;
const LONGEST_NAME = 100;

/** The groups these drawings are in and those around them: the text may come from any page. */
function groupsAround(items: readonly Drawing[], raw: unknown): DrawingGroup[] {
  const byId = new Map((normalizeDoc({ groups: raw }).groups ?? []).map((g) => [g.id, g]));
  const kept = new Map<string, DrawingGroup>();
  for (const d of items) {
    for (let g = d.group === undefined ? undefined : byId.get(d.group); g && !kept.has(g.id) && kept.size < MOST_GROUPS; g = g.parent === undefined ? undefined : byId.get(g.parent)) kept.set(g.id, g);
  }
  return Array.from(kept.values(), ({ id, name, parent }) => ({ id, name: name.slice(0, LONGEST_NAME), ...(parent !== undefined && kept.has(parent) && { parent }) }));
}

export function parseClip(text: string | null): Clip | null {
  if (!text?.includes('-drawings"')) return null;
  try {
    const raw = JSON.parse(text) as Partial<Omit<Clip, 'type'>> & { type?: string };
    if (!MARK.test(String(raw.type)) || !Array.isArray(raw.items)) return null;
    const items = raw.items.map(normalizeDrawing).filter((d): d is Drawing => d !== null && tool(d.tool) !== undefined);
    const groups = groupsAround(items, raw.groups);
    return items.length > 0 ? { type: TAG, v: 1, symbol: String(raw.symbol ?? ''), items, ...(groups.length > 0 && { groups }) } : null;
  } catch {
    return null;
  }
}

/** The copied drawings; kept in the browser so that other tabs can paste them. */
export function readClip(): Clip | null {
  try {
    const text = localStorage.getItem(KEY);
    return text ? parseClip(text) : own;
  } catch {
    return own;
  }
}

/** Something else was copied last. */
export function clearClip(): void {
  own = null;
  try {
    localStorage.removeItem(KEY);
  } catch {
    // Blocked storage held nothing.
  }
}

/** Groups all of whose drawings are among these, without the groups around them that are not. A single drawing leaves its group. */
export function wholeGroups(groups: readonly DrawingGroup[], members: (id: string) => readonly Drawing[], ids: readonly string[], always: readonly string[] = []): DrawingGroup[] {
  const taken = new Set(ids);
  const whole = groups.filter((g) => {
    const list = members(g.id);
    return list.length > 0 && (list.length > 1 || always.includes(g.id)) && list.every((d) => taken.has(d.id));
  });
  const kept = new Set(whole.map((g) => g.id));
  return whole.map(({ id, name, parent }) => ({ id, name, ...(parent && kept.has(parent) ? { parent } : {}) }));
}

async function take(m: DrawingManager, list: readonly Drawing[], group: string | undefined, cut: boolean): Promise<void> {
  if (list.length === 0) return;
  const groups = wholeGroups(m.groups(), m.members, list.map((d) => d.id), group ? [group] : []);
  const kept = new Set(groups.map((g) => g.id));
  // Not the place in the layout: that belongs to the chart it is pasted on. What is moved stays locked, a copy is there to be changed.
  const items = list.map(({ cell: _cell, group: g, mod: _mod, locked, ...d }) => ({ ...d, ...(g && kept.has(g) && { group: g }), ...(cut && locked && { locked }) }));
  const clip: Clip = { type: TAG, v: 1, symbol: m.c.symbol, items, ...(groups.length > 0 && { groups }) };
  const text = JSON.stringify(clip);
  own = null;
  try {
    localStorage.setItem(KEY, text);
  } catch {
    // Pasting then works inside this tab only, and what was copied before must not come instead.
    clearClip();
    own = clip;
  }
  const name = items.length === 1 ? m.nameOf(items[0]) : t('dr.selected', { n: items.length });
  toast({ title: t(cut ? 'dr.wasCut' : 'dr.copied', { name }), timeout: 2000 });
  // The text form reaches other browsers and machines; without permission the browser's own copy is enough.
  await navigator.clipboard?.writeText(text).catch(() => undefined);
}

export const copyDrawings = (m: DrawingManager, ids: readonly string[], group?: string): Promise<void> => take(m, m.many(ids), group, false);

/** Takes them off the chart; what is protected stays there and is not on the clipboard either. */
export function cutDrawings(m: DrawingManager, ids: readonly string[], group?: string): Promise<void> {
  const list = m.removable(m.many(ids));
  const done = take(m, list, group, true);
  m.remove(list.map((d) => d.id), { label: 'dr.do.cut' });
  return done;
}

/** A copy beside its original: a few bars to the right and a little lower. */
export const beside = (d: Drawing, ctx: GeoCtx, round: (p: number) => number): Drawing => moveBy(d, Math.max(2, Math.round(24 / ctx.spacing)), 24, ctx, round);

/** New names for the groups of a clip, so that it can be pasted more than once. */
export function freshGroups(groups: readonly DrawingGroup[] = []): { groups: DrawingGroup[]; idOf(old: string | undefined): string | undefined } {
  const ids = new Map(groups.map((g) => [g.id, newId('g')]));
  const idOf = (old: string | undefined): string | undefined => (old === undefined ? undefined : ids.get(old));
  return { groups: groups.map((g) => ({ id: idOf(g.id) as string, name: g.name, parent: idOf(g.parent) })), idOf };
}

/** Prices of one pane → prices where they are pasted. */
type Move = (p: number) => number;

/**
 * On another symbol the prices lie elsewhere: the middle of what is pasted goes to the middle of the view, heights
 * stay in proportion. Between panes the scales have nothing in common: it then fills the middle half of the view.
 */
export function moveTo(prices: readonly number[], view: { low: number; high: number }, sameKind: boolean): Move {
  const [low, high] = [Math.min(...prices), Math.max(...prices)];
  const mid = (low + high) / 2;
  const to = (view.low + view.high) / 2;
  if (sameKind) {
    const factor = to / mid;
    return Number.isFinite(factor) && factor > 0 ? (p) => p * factor : (p) => p;
  }
  const scale = high > low ? (view.high - view.low) / 2 / (high - low) : 0;
  return Number.isFinite(to + scale) ? (p) => to + (p - mid) * scale : (p) => p;
}

/** While the bars of another symbol are on their way there are no prices to paste at: it is done as soon as they are there. */
export function paste(m: DrawingManager, clip: Clip): void {
  const put = (): void =>
    m.arrival.when(
      () => pasteDrawings(m, clip),
      (symbol) => toast({ title: t('dr.paste.lost', { symbol: shortSymbol(symbol) }), kind: 'error' }),
    );
  // Copied on another page, of a tool that was not used on this one yet: its code settles it on its new place.
  const coming = toolsReady(clip.items.map((d) => d.tool));
  if (coming) void coming.catch(() => undefined).then(put);
  else put();
}

function pasteDrawings(m: DrawingManager, clip: Clip): void {
  const { c } = m;
  const ctx = m.context();
  if (!ctx) return;
  const foreign = clip.symbol !== c.symbol;
  const panes = c.panes.ids();
  const paneFor = (d: Drawing): string => (panes.includes(d.pane) ? d.pane : panes[0]);
  const moves = new Map<string, Move>();
  for (const from of new Set(clip.items.map((d) => d.pane))) {
    const to = panes.includes(from) ? from : panes[0];
    const prices = clip.items.filter((d) => d.pane === from && !tool(d.tool)?.screen).flatMap((d) => d.points.map((p) => p.p));
    const view = m.context(to);
    if (!view || prices.length === 0 || (from === to && (from !== MAIN || !foreign))) continue;
    const [a, b] = [view.p(view.h), view.p(0)];
    const move = moveTo(prices, { low: Math.min(a, b), high: Math.max(a, b) }, from === to);
    moves.set(from, to === MAIN ? (p) => c.roundToTick(move(p)) : move);
  }
  const { groups, idOf } = freshGroups(clip.groups);
  const taken = m.list();
  let z = Math.max(0, ...taken.map((d) => d.z + 1));
  const list = clip.items.map((raw): Drawing => {
    const pane = paneFor(raw);
    const next: Drawing = { ...raw, ...m.blank(raw.tool, pane), style: raw.style, points: raw.points, z: raw.z < 0 ? raw.z : z++, hidden: undefined, group: idOf(raw.group) };
    const move = tool(raw.tool)?.screen ? undefined : moves.get(raw.pane);
    if (move) next.points = raw.points.map((p) => ({ t: p.t, p: move(p.p) }));
    // Strikes and expiries of an option are others on another market.
    return foreign ? (tool(raw.tool)?.settle?.(next, m.context(pane) ?? ctx, true) ?? next) : next;
  });
  // Right on top of its original a copy could not be seen. All of them move then, or none: they belong together.
  const onTop = list.some((d) => taken.some((x) => x.tool === d.tool && x.pane === d.pane && JSON.stringify(x.points) === JSON.stringify(d.points)));
  const placed = onTop ? list.map((d) => beside(d, m.context(d.pane) ?? ctx, (p) => (d.pane === MAIN ? c.roundToTick(p) : p))) : list;
  m.add(placed, 'dr.do.paste', groups);
  m.select(placed.map((d) => d.id));
}
