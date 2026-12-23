import type { ChartController } from '../../chart/controller';
import { Emitter, type Unsub } from '../../core/events';
import type { MenuContext } from '../../core/contextmenu';

/** One line of the object tree. */
export interface TreeItem {
  id: string;
  title: string;
  icon: string;
  pane: string;
  visible: boolean;
  selected?: boolean;
  /** What a right click on the row, and its ⋯, is about */
  menu: Omit<MenuContext, 'x' | 'y' | 'origin'>;
  /** Commands of the buttons in the row; `arg` goes to all of them */
  arg: unknown;
  hide?: string;
  remove?: string;
  lock?: string;
  locked?: boolean;
  /** Commands of Ctrl+C and Ctrl+X, for all that is chosen with it, and of Ctrl+V */
  copy?: string;
  cut?: string;
  paste?: string;
  /** Double click */
  open?: string;
  select?(): void;
  /** Renames in place, after a second click on the title */
  rename?(name: string): void;
  /** The group it is in */
  group?: string;
  /** This line is a group itself; its `id` is what `group` of others names */
  isGroup?: boolean;
}

/** Where something was dropped: above a line, or into a group (at its top). */
export interface TreeDrop {
  before?: string;
  after?: string;
  into?: string;
  pane: string;
}

export interface TreeSource {
  id: string;
  /** Smaller comes first inside a pane */
  order: number;
  items(c: ChartController): TreeItem[];
  /** Calls back when `items` would answer differently. */
  watch(c: ChartController, changed: () => void): Unsub;
  /** Several lines can be selected (Ctrl, Shift). */
  selectMany?(c: ChartController, ids: string[]): void;
  /** Lines can be dragged to another place. */
  drop?(c: ChartController, ids: string[], to: TreeDrop): void;
}

let sources: TreeSource[] = [];

/** Features list their objects here: series and indicators are built in, drawings add theirs. */
export const objectTree = {
  events: new Emitter<{ changed: void }>(),
  addSource(s: TreeSource): Unsub {
    sources = [...sources.filter((x) => x.id !== s.id), s].sort((a, b) => a.order - b.order);
    objectTree.events.emit('changed', undefined);
    return () => {
      sources = sources.filter((x) => x !== s);
      objectTree.events.emit('changed', undefined);
    };
  },
  sources: (): readonly TreeSource[] => sources,
  /** Set by the open panel: starts renaming in place; false when the line is not on screen. */
  rename: null as ((id: string) => boolean) | null,
};

/** Groups with what is in them below, those of a folded one left out; with `want` whatever matches, and all groups open. Groups in a circle are at the top. */
export function arrangeTree(all: readonly TreeItem[], want: string, folded: ReadonlySet<string>): Array<TreeItem & { depth: number }> {
  const groups = new Map(all.filter((i) => i.isGroup).map((i) => [i.id, i]));
  const places = new Map(all.map((i, n) => [i, n]));
  const lines = new Map(all.flatMap((i, n) => (i.isGroup ? [] : [[i.id, n] as const])));
  /** A group stands where the first of its lines does. */
  const at = new Map(all.map((i) => [i, i.isGroup ? (i.menu.ids ?? []).reduce((min, id) => Math.min(min, lines.get(id) ?? Infinity), Infinity) : (places.get(i) as number)]));
  const inside = new Map<string | undefined, TreeItem[]>();
  for (const i of all) {
    const parent = i.group && groups.has(i.group) ? i.group : undefined;
    const list = inside.get(parent);
    if (list) list.push(i);
    else inside.set(parent, [i]);
  }
  for (const list of inside.values()) list.sort((a, b) => ((at.get(a) as number) === at.get(b) ? 0 : (at.get(a) as number) - (at.get(b) as number)));
  /** What matches, with every group around it */
  const found = new Set<TreeItem>();
  for (const i of all) {
    if (!i.title.toLowerCase().includes(want)) continue;
    for (let x: TreeItem | undefined = i; x && !found.has(x); x = x.group ? groups.get(x.group) : undefined) found.add(x);
  }
  const out: Array<TreeItem & { depth: number }> = [];
  const seen = new Set<TreeItem>();
  const level = (list: readonly TreeItem[], depth: number): void => {
    for (const i of list) {
      if (seen.has(i) || !found.has(i)) continue;
      seen.add(i);
      out.push({ ...i, depth });
      if (i.isGroup && (want || !folded.has(i.id))) level(inside.get(i.id) ?? [], depth + 1);
    }
  };
  level(inside.get(undefined) ?? [], 0);
  // Whoever goes up from a group and comes back to it never came to the top.
  const reached = new Set(inside.get(undefined));
  for (const i of reached) if (i.isGroup) inside.get(i.id)?.forEach((x) => reached.add(x));
  for (const start of groups.values()) {
    if (reached.has(start)) continue;
    const way = new Set<TreeItem>();
    let x: TreeItem | undefined = start;
    while (x && !way.has(x)) {
      way.add(x);
      x = x.group ? groups.get(x.group) : undefined;
    }
    if (x === start) level([start], 0);
  }
  return out;
}
