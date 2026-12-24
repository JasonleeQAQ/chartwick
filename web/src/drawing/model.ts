import { readInterval, type IntervalUnit } from '../core/time';

/** Unix seconds (source time) and a price in the pane's scale. Screen-fixed tools store fractions of the pane instead. */
export interface Anchor {
  t: number;
  p: number;
}

export type SyncMode = 'none' | 'layout' | 'global';

export interface UnitRange {
  on: boolean;
  min: number;
  max: number;
}

/** Intervals a drawing is shown on. A missing unit has no limit. */
export type IntervalVisibility = Partial<Record<IntervalUnit, UnitRange>>;

export interface Drawing {
  id: string;
  tool: string;
  pane: string;
  points: Anchor[];
  /** Only what differs from the tool's own defaults */
  style: Record<string, unknown>;
  text?: string;
  /** What a tool keeps besides points and style: copied bars, table cells */
  data?: Record<string, unknown>;
  locked?: boolean;
  hidden?: boolean;
  name?: string;
  group?: string;
  /** Below 0: under the bars */
  z: number;
  visibility?: IntervalVisibility;
  sync?: SyncMode;
  /** The chart it belongs to while it is not synced */
  cell?: string;
  createdAt: number;
  /** Splits of the stock its prices were turned for, or were left in spite of; see split-model.ts */
  splits?: unknown;
  /** Per-drawing revision; the larger one wins when two tabs saved. */
  mod?: number;
}

export interface DrawingGroup {
  id: string;
  name: string;
  parent?: string;
  mod?: number;
}

/** A document of kind `drawings`. */
export interface DrawingsDoc {
  v: 1;
  items: Drawing[];
  groups?: DrawingGroup[];
  /** Only in this page: entries that are no drawings; they are stored among the items */
  unread?: unknown[];
  /** Removed ids → revision of the removal, so that another tab does not bring them back */
  gone?: Record<string, number>;
}

export const GLOBAL = 'global';
export const docId = (layout: string, symbol: string): string =>
  `${layout}~${symbol}`.replace(/[^\w.:~|-]/g, '_').slice(0, 160);

let seq = 0;
/** Short, unique across tabs. */
export const newId = (prefix = 'd'): string =>
  `${prefix}${Date.now().toString(36)}${(seq = (seq + 1) % 1296).toString(36).padStart(2, '0')}${Math.floor(
    Math.random() * 46656,
  )
    .toString(36)
    .padStart(3, '0')}`;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** What the server (or the clipboard) holds, with everything unusable left out. */
export function normalizeDrawing(raw: unknown): Drawing | null {
  if (!isObj(raw) || typeof raw.id !== 'string' || typeof raw.tool !== 'string' || !Array.isArray(raw.points)) return null;
  const points = raw.points.filter(
    (p): p is Anchor => isObj(p) && Number.isFinite(p.t) && Number.isFinite(p.p),
  );
  if (points.length === 0 || points.length !== raw.points.length) return null;
  return {
    ...(raw as object),
    id: raw.id,
    tool: raw.tool,
    pane: typeof raw.pane === 'string' ? raw.pane : 'main',
    points: points.map(({ t, p }) => ({ t, p })),
    style: isObj(raw.style) ? raw.style : {},
    z: Number.isFinite(raw.z) ? (raw.z as number) : 0,
    createdAt: Number.isFinite(raw.createdAt) ? (raw.createdAt as number) : 0,
  };
}

/** Groups that would be inside themselves: one of each loop stands alone instead. Two devices, or a text from elsewhere, can make one. */
export function withoutLoops(groups: readonly DrawingGroup[]): DrawingGroup[] {
  const byId = new Map(groups.map((g) => [g.id, g]));
  const good = new Set<string>();
  const cut = new Set<string>();
  for (const { id } of groups) {
    const way = new Set<string>();
    let at = byId.get(id);
    while (at && !good.has(at.id)) {
      way.add(at.id);
      const next = at.parent;
      if (next && way.has(next)) {
        cut.add(at.id);
        break;
      }
      at = next ? byId.get(next) : undefined;
    }
    way.forEach((x) => good.add(x));
  }
  return groups.map((g) => (cut.has(g.id) ? { ...g, parent: undefined } : g));
}

export function normalizeDoc(raw: unknown): DrawingsDoc {
  const r = isObj(raw) ? raw : {};
  const items: Drawing[] = [];
  const unread: unknown[] = [];
  for (const x of Array.isArray(r.items) ? (r.items as unknown[]) : []) {
    const d = normalizeDrawing(x);
    if (d) items.push(d);
    else if (x !== null) unread.push(x);
  }
  const groups = (Array.isArray(r.groups) ? r.groups : []).filter(
    (g): g is DrawingGroup => isObj(g) && typeof g.id === 'string' && typeof g.name === 'string',
  );
  const gone: Record<string, number> = {};
  if (isObj(r.gone)) for (const [k, v] of Object.entries(r.gone)) if (typeof v === 'number') gone[k] = v;
  return { v: 1, items, groups: withoutLoops(groups), gone, ...(unread.length > 0 && { unread }) };
}

/** The document as the server gets it. */
export const storedDoc = ({ unread = [], ...d }: DrawingsDoc): DrawingsDoc => (unread.length > 0 ? { ...d, items: [...d.items, ...(unread as Drawing[])] } : d);

const goneAt = (gone: Record<string, number>, raw: unknown): boolean => isObj(raw) && typeof raw.id === 'string' && raw.id in gone;

const MOST_GONE = 400;

/** Newest version of every drawing and group from both sides; equal revisions keep `mine`. */
export function mergeDocs(theirs: DrawingsDoc, mine: DrawingsDoc): DrawingsDoc {
  // An id may be the name of something that every object has.
  const gone = Object.assign(Object.create(null) as Record<string, number>, theirs.gone);
  for (const [id, mod] of Object.entries(mine.gone ?? {})) gone[id] = Math.max(gone[id] ?? 0, mod);
  const join = <T extends { id: string; mod?: number }>(a: readonly T[], b: readonly T[]): T[] => {
    const out = new Map(a.map((x) => [x.id, x]));
    for (const x of b) {
      const other = out.get(x.id);
      if (!other || (x.mod ?? 0) >= (other.mod ?? 0)) out.set(x.id, x);
    }
    return Array.from(out.values()).filter((x) => (gone[x.id] ?? -1) < (x.mod ?? 0));
  };
  const items = join(theirs.items, mine.items);
  const groups = withoutLoops(join(theirs.groups ?? [], mine.groups ?? []));
  const alive = new Set([...items, ...groups].map((x) => x.id));
  const rest = Object.entries(gone)
    .filter(([id]) => !alive.has(id))
    .sort((a, b) => b[1] - a[1])
    .slice(0, MOST_GONE);
  // No tab makes them, so the server knows best which there are.
  const unread = theirs.unread?.filter((x) => !goneAt(gone, x)) ?? [];
  return { v: 1, items, groups, gone: Object.fromEntries(rest), ...(unread.length > 0 && { unread }) };
}

/**
 * Both joined, where `mine` last heard of the server when that had `had` (id → revision). What it had, has no longer and
 * was not touched here since was removed by somebody else, also when so much was removed at once that `gone` does not
 * name it any more.
 */
export function joinDocs(theirs: DrawingsDoc, mine: DrawingsDoc, had: ReadonlyMap<string, unknown>): DrawingsDoc {
  const have = new Set([...theirs.items, ...(theirs.groups ?? [])].map((x) => x.id));
  const own = (x: { id: string; mod?: number }): boolean => have.has(x.id) || had.get(x.id) !== (x.mod ?? 0);
  return mergeDocs(theirs, { ...mine, items: mine.items.filter(own), groups: mine.groups?.filter(own) });
}

/** What an earlier page could not send, with what the server has by now. `base`: `Book.base` of that page. */
export const recoverDrawings = (server: unknown, mine: unknown, base?: unknown): DrawingsDoc =>
  storedDoc(joinDocs(normalizeDoc(server), normalizeDoc(mine), new Map(Object.entries(isObj(base) ? base : {}))));

// --- Visibility per interval ---------------------------------------------------

export const UNITS: ReadonlyArray<{ unit: IntervalUnit; max: number }> = [
  { unit: 's', max: 59 },
  { unit: 'm', max: 1440 },
  { unit: 'h', max: 24 },
  { unit: 'D', max: 366 },
  { unit: 'W', max: 52 },
  { unit: 'M', max: 12 },
];

export function visibleOn(v: IntervalVisibility | undefined, tf: string): boolean {
  const iv = v && readInterval(tf);
  const r = iv ? v[iv.unit] : undefined;
  return !iv || !r || (r.on && iv.n >= r.min && iv.n <= r.max);
}

export type IntervalMode = 'current' | 'currentAndAbove' | 'currentAndBelow' | 'all';

/** The menu's shortcuts for the visibility page. */
export function visibilityFor(mode: IntervalMode, tf: string): IntervalVisibility | undefined {
  const iv = readInterval(tf);
  if (mode === 'all' || !iv) return undefined;
  const at = UNITS.findIndex((u) => u.unit === iv.unit);
  const out: IntervalVisibility = {};
  UNITS.forEach(({ unit, max }, i) => {
    if (i === at) {
      out[unit] = { on: true, min: mode === 'currentAndBelow' ? 1 : iv.n, max: mode === 'currentAndAbove' ? max : iv.n };
    } else if (mode === 'current' || (mode === 'currentAndAbove' ? i < at : i > at)) {
      out[unit] = { on: false, min: 1, max };
    }
  });
  return out;
}

/** Which of the shortcuts describes the setting; null for a hand-made one. */
export function intervalModeOf(v: IntervalVisibility | undefined, tf: string): IntervalMode | null {
  if (!v || Object.keys(v).length === 0) return 'all';
  const same = (a: IntervalVisibility, b: IntervalVisibility): boolean =>
    UNITS.every(({ unit, max }) => {
      const full = { on: true, min: 1, max };
      const x = a[unit] ?? full;
      const y = b[unit] ?? full;
      return x.on === y.on && (!x.on || (x.min === y.min && x.max === y.max));
    });
  return (['current', 'currentAndAbove', 'currentAndBelow'] as const).find((m) => same(v, visibilityFor(m, tf) ?? {})) ?? null;
}
