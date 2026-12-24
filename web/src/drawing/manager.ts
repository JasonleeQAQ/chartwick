import type { ChartController } from '../chart/controller';
import { openingsOf } from '../chart/openings';
import { MAIN } from '../chart/panes';
import { HIT, type ChartPlugin } from '../chart/plugins';
import type { PointerInfo } from '../chart/pointer';
import { charts } from '../chart/host';
import { Disposer, Emitter, type Unsub } from '../core/events';
import { t } from '../core/i18n';
import { Arrival } from './arrival';
import { books, type AnyChange, type Change } from './book';
import type { GeoCtx, OlderBars } from './context';
import { midway } from './edit';
import { Ink } from './ink';
import { DrawingHistory } from './older-bars';
import { Interaction } from './interact';
import { PaneLayer, type LayerSource } from './layer';
import { docId, GLOBAL, newId, visibleOn, withoutLoops, type Anchor, type Drawing, type DrawingGroup, type IntervalVisibility, type SyncMode } from './model';
import { styleOf, tool, toolEvents, toolsReady, type Handle, type ToolDef } from './registry';
import { pictures } from './pictures';
import { session } from './session';
import type { Shape } from './shapes';
import { defaultStyle, rememberStyle } from './templates';
import { VolumeBars } from './volume-bars';

export type OrderTo = 'front' | 'back' | 'forward' | 'backward';

const managers = new WeakMap<ChartController, DrawingManager>();
export const drawingsOf = (c: ChartController | null | undefined): DrawingManager | undefined => (c ? managers.get(c) : undefined);
/** What cannot be drawn may be another on some chart; for those who may be here before the charts' drawings are. */
export const drawingEvents = new Emitter<{ left: void }>();
export const allManagers = (): DrawingManager[] => charts.all().map((c) => managers.get(c)).filter((m) => m !== undefined);

/** A stored drawing that is not shown, and how to be rid of it */
export interface DrawingLeft {
  raw: unknown;
  d?: Drawing;
  error?: string;
  remove(): void;
}

const mine = (d: Drawing, cell: string): boolean => d.sync === 'layout' || d.sync === 'global' || !d.cell || d.cell === cell;
const byOrder = (a: Drawing, b: Drawing): number => a.z - b.z || a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1);

/** The drawings of one chart: which are shown, what is selected, and every change the user makes to them. */
export class DrawingManager implements ChartPlugin, LayerSource {
  readonly id = 'drawings';
  readonly events = new Emitter<{ changed: void }>();
  c!: ChartController;
  version = 0;
  volume!: VolumeBars;
  older!: OlderBars;
  hover: string | null = null;
  interact!: Interaction;
  arrival!: Arrival;
  private ink!: Ink;
  private docs: [layout: string, global: string] = ['', ''];
  private all: Drawing[] = [];
  private shown = new Map<string, Drawing[]>();
  private layers = new Map<string, { layer: PaneLayer; off: Unsub }>();
  private readonly off = new Disposer();

  attach(c: ChartController): Unsub {
    this.c = c;
    managers.set(c, this);
    this.arrival = new Arrival(c);
    this.interact = new Interaction(this);
    this.ink = new Ink(this);
    c.time.beyond = openingsOf(c);
    this.older = new DrawingHistory(c);
    this.volume = new VolumeBars(c, () => {
      this.version++;
      this.redraw();
    });
    const hold = (): number[] => [...this.all.flatMap((d) => d.points), ...this.interact.creator.points].map((a) => a.t);
    c.holds.add(hold);
    this.off.add(
      () => c.holds.delete(hold),
      books.events.on('changed', ({ doc }) => {
        if (this.docs.includes(doc)) this.refresh();
      }),
      c.events.on('symbol', () => this.openDocs()),
      c.events.on('tf', () => {
        this.interact.cancel();
        this.refresh();
      }),
      c.events.on('bars', () => this.version++),
      c.events.on('type', () => this.version++),
      // Trading days are counted by it.
      c.events.on('info', () => this.version++),
      c.events.on('panes', () => this.syncLayers()),
      // Other bars: a stock that has split comes anew.
      c.events.on('status', (s) => s.state === 'ready' && drawingEvents.emit('left', undefined)),
      session.events.on('selection', () => this.redraw()),
      pictures.events.on('loaded', () => this.redraw()),
      toolEvents.on('loaded', () => {
        this.version++;
        this.refresh();
      }),
      session.events.on('modes', () => this.refresh()),
      c.addHitTester({ order: HIT.drawing, test: (p) => this.hitForMenu(p) }),
      ...this.interact.handlers(),
      this.ink.use(),
    );
    this.syncLayers();
    this.openDocs();
    return () => {
      if (session.selection.owner === this) session.select(null, []);
      this.interact.destroy();
      this.arrival.destroy();
      this.volume.destroy();
      this.off.dispose();
      for (const { off } of this.layers.values()) off();
      this.layers.clear();
      managers.delete(c);
      this.events.clear();
    };
  }

  private openDocs(): void {
    this.interact?.cancel();
    if (session.selection.owner === this) session.select(null, []);
    this.docs = [docId(session.layoutId(), this.c.symbol), docId(GLOBAL, this.c.symbol)];
    this.docs.forEach((d) => books.open(d));
    this.refresh();
  }

  private syncLayers(): void {
    const ids = this.c.panes.ids();
    for (const [id, { off }] of this.layers) {
      if (ids.includes(id)) continue;
      off();
      this.layers.delete(id);
    }
    for (const id of ids) {
      if (this.layers.has(id)) continue;
      const layer = new PaneLayer(this, id);
      this.layers.set(id, { layer, off: this.c.panes.attachPrimitive(id, layer) });
    }
    this.redraw();
  }

  // --- What could not be drawn -----------------------------------------------------

  /** By drawing, as it was when it failed */
  private broken = new WeakMap<Drawing, string>();
  fail = (d: Drawing, err: unknown): void => {
    if (this.broken.has(d)) return;
    console.warn(`drawing "${d.tool}" failed`, err);
    this.broken.set(d, (err as Error | null)?.message ?? String(err));
    // Not while the chart is being painted.
    setTimeout(() => !this.c.gone && drawingEvents.emit('left', undefined));
  };

  /** Stored drawings that are not on the chart though nobody has hidden them. */
  left(): DrawingLeft[] {
    return this.docs.flatMap((doc) => {
      const book = books.get(doc);
      if (!book) return [];
      return [
        ...book.unread.map((raw): DrawingLeft => ({ raw, remove: () => books.removeUnread(doc, [raw]) })),
        ...Array.from(book.items.values())
          .filter((d) => mine(d, this.c.id) && (!tool(d.tool) || this.broken.has(d)))
          .map((d): DrawingLeft => ({ raw: d, d, error: this.broken.get(d), remove: () => this.commit([{ doc, id: d.id, before: d, after: null }], 'common.remove') })),
      ];
    });
  }

  /** Draws them once more. */
  again(): void {
    this.broken = new WeakMap();
    this.version++;
    this.redraw();
    drawingEvents.emit('left', undefined);
  }

  // --- What is there --------------------------------------------------------------

  /** Everything of this chart, lowest first, also what is hidden. */
  list = (): readonly Drawing[] => this.all;
  get = (id: string): Drawing | undefined => this.docs.map((d) => books.get(d)?.items.get(id)).find((d) => d);
  many = (ids: readonly string[]): Drawing[] => ids.map((id) => this.get(id)).filter((d) => d !== undefined);
  groups(): DrawingGroup[] {
    return withoutLoops(this.docs.flatMap((d) => Array.from(books.get(d)?.groups.values() ?? [])));
  }
  isShown = (d: Drawing): boolean => !d.hidden && !session.hideAll && visibleOn(d.visibility, this.c.tf);
  docOf = (d: Pick<Drawing, 'sync'>): string => this.docs[d.sync === 'global' ? 1 : 0];

  /** Takes over what the documents hold now. */
  refresh(): void {
    this.all = this.docs
      .flatMap((d) => Array.from(books.get(d)?.items.values() ?? []))
      .filter((d) => tool(d.tool) && mine(d, this.c.id))
      .sort(byOrder);
    // Until then they are not drawn; a failure is tried again with the next change.
    toolsReady(this.all.map((d) => d.tool))?.catch((err: unknown) => console.warn('the code of a drawing tool did not come', err));
    this.shown = new Map();
    const everywhere: Drawing[] = [];
    for (const d of this.all) {
      if (!this.isShown(d)) continue;
      const list = this.shown.get(d.pane);
      if (list) list.push(d);
      else this.shown.set(d.pane, [d]);
      if (tool(d.tool)?.allPanes) everywhere.push(d);
    }
    for (const pane of this.c.panes.ids()) {
      const guests = everywhere.filter((d) => d.pane !== pane);
      if (guests.length > 0) this.shown.set(pane, [...guests, ...(this.shown.get(pane) ?? [])]);
    }
    const { owner, ids } = session.selection;
    if (owner === this) {
      const left = ids.filter((id) => this.get(id));
      if (left.length < ids.length) session.select(this, left);
    }
    this.redraw();
    this.events.emit('changed', undefined);
    drawingEvents.emit('left', undefined);
  }

  drawings = (pane: string): readonly Drawing[] => this.shown.get(pane) ?? [];
  isSelected = (id: string): boolean => session.selection.owner === this && session.selection.ids.includes(id);
  isActive = (id: string): boolean => id === this.hover || this.isSelected(id);
  overlay = (pane: string, ctx: GeoCtx): { shapes: Shape[]; handles: Handle[] } => {
    const o = this.interact.overlay(pane, ctx);
    return { ...o, shapes: [...o.shapes, ...this.ink.shapes(pane)] };
  };
  aimed = (pane: string): Anchor | null => this.interact.aimed(pane);
  layer = (pane: string): PaneLayer | undefined => this.layers.get(pane)?.layer;
  context = (pane = MAIN): GeoCtx | null => this.layer(pane)?.context() ?? null;

  redraw(): void {
    for (const { layer } of this.layers.values()) layer.redraw();
  }

  get selected(): readonly string[] {
    return session.selection.owner === this ? session.selection.ids : [];
  }
  select(ids: readonly string[]): void {
    session.select(this, ids);
  }
  toggle(id: string): void {
    this.select(this.isSelected(id) ? this.selected.filter((x) => x !== id) : [...this.selected, id]);
  }

  private hitForMenu(p: PointerInfo): ReturnType<Parameters<ChartController['addHitTester']>[0]['test']> {
    const hit = this.layer(p.pane)?.hit({ x: p.paneX, y: p.paneY }, p.touch);
    if (!hit) return null;
    const several = this.selected.length > 1 && this.selected.includes(hit.d.id);
    return {
      target: several ? 'drawings' : 'drawing',
      ids: several ? this.selected.slice() : [hit.d.id],
      data: { part: hit.part, x: p.paneX, y: p.paneY },
      title: several ? t('dr.selected', { n: this.selected.length }) : this.nameOf(hit.d),
      cursor: hit.handle?.cursor ?? 'pointer',
      open: 'drawing.open',
    };
  }

  /** What a tool needs to be drawn, for scripts and tests */
  toolInfo = (id: string): Pick<ToolDef, 'points' | 'text'> | null => {
    const d = tool(id);
    return d ? { points: d.points, text: d.text } : null;
  };

  nameOf = (d: Drawing): string => d.name || (tool(d.tool)?.called?.(d) ?? t(tool(d.tool)?.title ?? d.tool));

  // --- Changes, all undoable ----------------------------------------------------------

  commit(changes: readonly AnyChange[], label: string, mergeKey?: string): void {
    books.commit(changes, { stack: this.c.undo, label: t(label), mergeKey });
  }

  /** Changes several drawings; fn answers the new version, or null to leave one as it is. */
  update(ids: readonly string[], label: string, fn: (d: Drawing) => Drawing | null, mergeKey?: string): void {
    const changes: Change[] = [];
    for (const d of this.many(ids)) {
      const next = fn(d);
      if (!next || next === d) continue;
      const [from, to] = [this.docOf(d), this.docOf(next)];
      if (from === to) changes.push({ doc: from, id: d.id, before: d, after: next });
      else changes.push({ doc: from, id: d.id, before: d, after: null }, { doc: to, id: d.id, before: null, after: next });
    }
    this.commit(changes, label, mergeKey && `${mergeKey}:${ids.join()}`);
  }

  /** A new drawing with everything but its place: the last style, the sync of the layout, on top. */
  blank(toolId: string, pane: string): Drawing {
    const sync = session.newSync();
    const kind = tool(toolId)?.makes ?? toolId;
    return {
      id: newId(),
      tool: kind,
      pane,
      points: [],
      style: defaultStyle(kind),
      z: Math.max(0, ...this.all.filter((d) => d.pane === pane).map((d) => d.z + 1)),
      sync,
      ...(sync === 'none' ? { cell: this.c.id } : {}),
      createdAt: Date.now(),
    };
  }

  add(list: readonly Drawing[], label = 'dr.do.add', groups: readonly DrawingGroup[] = []): void {
    this.commit(
      [
        ...groups.map((g) => ({ doc: this.docs[0], group: g.id, before: null, after: g })),
        ...list.map((d) => ({ doc: this.docOf(d), id: d.id, before: null, after: d })),
      ],
      label,
    );
  }

  /** What may be removed: locked drawings too, unless the user wants to keep them. */
  removable = (list: readonly Drawing[] = this.list()): Drawing[] => list.filter((d) => !(d.locked && session.keepLocked));

  remove(ids: readonly string[], opts: { label?: string } = {}): void {
    const list = this.removable(this.many(ids));
    if (list.length === 0) return;
    const gone = new Set(list.map((d) => d.id));
    const changes: AnyChange[] = list.map((d) => ({ doc: this.docOf(d), id: d.id, before: d, after: null }));
    // Groups nobody is in any more go with them.
    for (const doc of this.docs) {
      for (const g of books.get(doc)?.groups.values() ?? []) {
        const members = this.members(g.id);
        if (members.length > 0 && members.every((d) => gone.has(d.id))) changes.push({ doc, group: g.id, before: g, after: null });
      }
    }
    this.commit(changes, opts.label ?? 'dr.do.remove');
  }

  /** Copies next to the originals (or exactly on them), selected afterwards. */
  clone(ids: readonly string[], place: (d: Drawing) => Drawing): string[] {
    const list = this.many(ids).map((d) => ({ ...place(d), id: newId(), createdAt: Date.now(), locked: undefined, group: undefined }));
    let z = Math.max(0, ...this.all.map((d) => d.z + 1));
    for (const d of list) if (d.z >= 0) d.z = z++;
    this.add(list, 'dr.do.clone');
    this.select(list.map((d) => d.id));
    return list.map((d) => d.id);
  }

  setLocked(ids: readonly string[], on: boolean): void {
    this.update(ids, on ? 'dr.do.lock' : 'dr.do.unlock', (d) => (Boolean(d.locked) === on ? null : { ...d, locked: on || undefined }));
  }

  setHidden(ids: readonly string[], on: boolean): void {
    this.update(ids, on ? 'dr.do.hide' : 'dr.do.show', (d) => (Boolean(d.hidden) === on ? null : { ...d, hidden: on || undefined }));
    if (on && session.selection.owner === this) session.select(this, this.selected.filter((id) => !ids.includes(id)));
  }

  setSync(ids: readonly string[], sync: SyncMode): void {
    this.update(ids, 'dr.do.sync', (d) => ({ ...d, sync, cell: sync === 'none' ? this.c.id : undefined }));
  }

  setVisibility(ids: readonly string[], v: IntervalVisibility | undefined): void {
    this.update(ids, 'dr.do.visibility', (d) => ({ ...d, visibility: v }));
  }

  setText(id: string, text: string): void {
    this.update([id], 'dr.do.text', (d) => (d.text === text ? null : { ...d, text }), 'text');
  }

  rename(id: string, name: string): void {
    this.update([id], 'dr.do.rename', (d) => ({ ...d, name: name.trim() || undefined }));
  }

  movePane(ids: readonly string[], pane: string): void {
    const to = this.context(pane);
    this.update(ids, 'dr.do.movePane', (d) => {
      const from = this.context(d.pane);
      if (d.pane === pane || (tool(d.tool)?.mainOnly && pane !== MAIN)) return null;
      if (tool(d.tool)?.screen || !to) return { ...d, pane };
      if (!from) return { ...d, pane, points: midway(d.points, to) };
      // The other pane has another scale: the drawing keeps its height on the screen.
      const at = (p: number): number => {
        const v = to.p((from.y(p) / from.h) * to.h);
        return Number.isFinite(v) ? v : p;
      };
      return { ...d, pane, points: d.points.map((a) => ({ t: a.t, p: at(a.p) })) };
    });
  }

  /** Style edits by key; other keys of the style stay. New drawings of the tool take them over. */
  setStyle(ids: readonly string[], patch: Record<string, unknown>, label = 'dr.do.style'): void {
    this.update(
      ids,
      label,
      (d) => {
        const have = styleOf<Record<string, unknown>>(d);
        const known = Object.fromEntries(Object.entries(patch).filter(([k]) => k in have));
        return Object.keys(known).length > 0 ? { ...d, style: { ...d.style, ...known } } : null;
      },
      `style:${Object.keys(patch).join()}`,
    );
    for (const d of this.many(ids)) rememberStyle(d);
  }

  /** Front and back mean before and behind everything, the bars included. */
  order(ids: readonly string[], to: OrderTo): void {
    const BARS = 'bars';
    const pane = this.get(ids[0])?.pane ?? MAIN;
    const list = this.all.filter((d) => d.pane === pane);
    const split = list.findIndex((d) => d.z >= 0);
    const seq: string[] = list.map((d) => d.id);
    seq.splice(split < 0 ? seq.length : split, 0, BARS);
    const mine = new Set(ids);
    const moving = seq.filter((id) => mine.has(id));
    const rest = seq.filter((id) => !mine.has(id));
    let next: string[];
    if (to === 'front') next = [...rest, ...moving];
    else if (to === 'back') next = [...moving, ...rest];
    else {
      next = seq.slice();
      const step = to === 'forward' ? 1 : -1;
      for (const id of step > 0 ? moving.slice().reverse() : moving) {
        const i = next.indexOf(id);
        const j = i + step;
        if (j < 0 || j >= next.length || mine.has(next[j])) continue;
        [next[i], next[j]] = [next[j], next[i]];
      }
    }
    this.applyOrder(next, BARS, 'dr.do.order');
  }

  /** Puts drawings in the given order, lowest first; `bars` stands for the bars. */
  applyOrder(seq: readonly string[], bars: string, label: string): void {
    const zero = seq.indexOf(bars);
    this.update(
      seq.filter((id) => id !== bars),
      label,
      (d) => {
        const z = seq.indexOf(d.id) - zero - (seq.indexOf(d.id) > zero ? 1 : 0);
        return z === d.z ? null : { ...d, z };
      },
    );
  }

  canOrder(id: string, to: OrderTo): boolean {
    const d = this.get(id);
    if (!d) return false;
    const list = this.all.filter((x) => x.pane === d.pane);
    return to === 'front' || to === 'forward' ? list.at(-1) !== d || d.z < 0 : list[0] !== d || d.z >= 0;
  }

  // --- Groups ----------------------------------------------------------------------------

  /** Drawings in a group and in the groups inside it. */
  members = (group: string): Drawing[] => {
    const inner = new Map<string, string[]>();
    for (const { id, parent } of this.groups()) {
      const list = parent && inner.get(parent);
      if (list) list.push(id);
      else if (parent) inner.set(parent, [id]);
    }
    // A set gives what is added while it is walked through, and each only once.
    const inside = new Set([group]);
    for (const id of inside) inner.get(id)?.forEach((x) => inside.add(x));
    return this.all.filter((d) => d.group && inside.has(d.group));
  };

  /** Puts drawings (and whole groups) into a new group. Answers its id. */
  group(ids: readonly string[], groupIds: readonly string[] = []): string {
    const id = newId('g');
    const used = new Set(this.groups().map((g) => g.name));
    let n = 1;
    while (used.has(t('dr.group.name', { n }))) n++;
    const list = this.many(ids);
    const inner = this.groups().filter((g) => groupIds.includes(g.id));
    const parents = new Set([...list.map((d) => d.group), ...inner.map((g) => g.parent)]);
    const parent = parents.size === 1 ? [...parents][0] : undefined;
    this.commit(
      [
        { doc: this.docs[0], group: id, before: null, after: { id, name: t('dr.group.name', { n }), parent } },
        ...list.map((d) => ({ doc: this.docOf(d), id: d.id, before: d, after: { ...d, group: id } })),
        ...inner.map((g) => ({ doc: this.docOfGroup(g.id), group: g.id, before: g, after: { ...g, parent: id } })),
      ],
      'dr.do.group',
    );
    return id;
  }

  private docOfGroup = (id: string): string => this.docs.find((d) => books.get(d)?.groups.has(id)) ?? this.docs[0];

  editGroup(id: string, patch: Partial<DrawingGroup>, label = 'dr.do.rename'): void {
    const doc = this.docOfGroup(id);
    const g = books.get(doc)?.groups.get(id);
    if (g) this.commit([{ doc, group: id, before: g, after: { ...g, ...patch } }], label);
  }

  /** Dissolves a group; what is in it moves up to the group around it. */
  ungroup(id: string): void {
    const doc = this.docOfGroup(id);
    const g = books.get(doc)?.groups.get(id);
    if (!g) return;
    this.commit(
      [
        ...this.all.filter((d) => d.group === id).map((d) => ({ doc: this.docOf(d), id: d.id, before: d, after: { ...d, group: g.parent } })),
        ...this.groups()
          .filter((x) => x.parent === id)
          .map((x) => ({ doc: this.docOfGroup(x.id), group: x.id, before: x, after: { ...x, parent: g.parent } })),
        { doc, group: id, before: g, after: null },
      ],
      'dr.do.ungroup',
    );
  }

  setGroup(ids: readonly string[], group: string | undefined): void {
    this.update(ids, 'dr.do.group', (d) => (d.group === group ? null : { ...d, group }));
  }
}
