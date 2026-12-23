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
