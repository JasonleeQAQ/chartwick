import { toast } from '../ui/toast';
import { t } from '../core/i18n';
import type { GeoCtx } from './context';
import { moveBy } from './edit';
import type { DrawingManager } from './manager';
import { newId, normalizeDrawing, type Drawing } from './model';
import { tool } from './registry';

const KEY = 'chartwick.drawings';
/** Marks our text on the system clipboard */
const TAG = 'chartwick-drawings';

interface Clip {
  type: typeof TAG;
  v: 1;
  symbol: string;
  items: Drawing[];
}

let own: Clip | null = null;

export function parseClip(text: string | null): Clip | null {
  if (!text?.includes(TAG)) return null;
  try {
    const raw = JSON.parse(text) as Partial<Clip>;
    if (raw.type !== TAG || !Array.isArray(raw.items)) return null;
    const items = raw.items.map(normalizeDrawing).filter((d): d is Drawing => d !== null && tool(d.tool) !== undefined);
    return items.length > 0 ? { type: TAG, v: 1, symbol: String(raw.symbol ?? ''), items } : null;
  } catch {
    return null;
  }
}

/** The copied drawings; kept in the browser so that other tabs can paste them. */
export function readClip(): Clip | null {
  try {
    const text = localStorage.getItem(KEY);
    return text ? parseClip(text) : null;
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

export async function copyDrawings(m: DrawingManager, ids: readonly string[]): Promise<void> {
  // Not the place in the layout: that belongs to the chart it is pasted on.
  const items = m.many(ids).map(({ cell: _cell, group: _group, mod: _mod, locked: _locked, ...d }) => d);
  if (items.length === 0) return;
  own = { type: TAG, v: 1, symbol: m.c.symbol, items };
  const text = JSON.stringify(own);
  try {
    localStorage.setItem(KEY, text);
  } catch {
    // Storage is blocked: pasting then works inside this tab only.
  }
  // The text form reaches other browsers and machines; without permission the browser's own copy is enough.
  await navigator.clipboard?.writeText(text).catch(() => undefined);
  toast({ title: t('dr.copied', { name: items.length === 1 ? m.nameOf(items[0]) : t('dr.selected', { n: items.length }) }), timeout: 2000 });
}

/** A copy beside its original: a few bars to the right and a little lower. */
export const beside = (d: Drawing, ctx: GeoCtx, round: (p: number) => number): Drawing => moveBy(d, Math.max(2, Math.round(24 / ctx.spacing)), 24, ctx, round);

export function pasteDrawings(m: DrawingManager, clip: Clip): void {
  const { c } = m;
  const ctx = m.context();
  if (!ctx) return;
  const foreign = clip.symbol !== c.symbol;
  const panes = c.panes.ids();
  const main = clip.items.filter((d) => !tool(d.tool)?.screen);
  // On another symbol the prices lie elsewhere: the middle of what is pasted goes to the middle of the view.
  const prices = main.flatMap((d) => d.points.map((p) => p.p));
  const factor = foreign && prices.length > 0 ? ctx.p(ctx.h / 2) / ((Math.min(...prices) + Math.max(...prices)) / 2) : 1;
  const taken = m.list();
  let z = Math.max(0, ...taken.map((d) => d.z + 1));
  const list = clip.items.map((raw): Drawing => {
    const pane = panes.includes(raw.pane) ? raw.pane : panes[0];
    let next: Drawing = { ...raw, ...m.blank(raw.tool, pane), style: raw.style, points: raw.points, z: raw.z < 0 ? raw.z : z++, hidden: undefined };
    if (foreign && Number.isFinite(factor) && factor > 0 && !tool(raw.tool)?.screen) {
      next.points = raw.points.map((p) => ({ t: p.t, p: c.roundToTick(p.p * factor) }));
    }
    // Right on top of its original a copy could not be seen.
    const same = taken.some((x) => x.tool === next.tool && JSON.stringify(x.points) === JSON.stringify(next.points));
    if (same) next = beside(next, m.context(pane) ?? ctx, (p) => (pane === panes[0] ? c.roundToTick(p) : p));
    return next;
  });
  m.add(list, 'dr.do.paste');
  m.select(list.map((d) => d.id));
}
