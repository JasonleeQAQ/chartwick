import { Emitter, type Unsub } from '../core/events';

export interface ToolbarPart {
  id: string;
  /** Smaller stands first */
  order: number;
  /** Fills `host`; what it returns runs when the part is taken away. */
  create(host: HTMLElement): void | (() => void);
}

/** A bar of the shell that features fill. It takes no room while it is empty, unless `expected` says that something is coming. */
export class ToolbarSlot {
  readonly events = new Emitter<{ changed: void }>();
  private parts: ToolbarPart[] = [];
  /** Keeps the bar's room free, so that the charts do not move when its parts arrive. */
  expected = false;

  register(p: ToolbarPart): Unsub {
    this.parts = [...this.parts.filter((x) => x.id !== p.id), p].sort((a, b) => a.order - b.order);
    this.events.emit('changed', undefined);
    return () => {
      this.parts = this.parts.filter((x) => x !== p);
      this.events.emit('changed', undefined);
    };
  }

  list = (): readonly ToolbarPart[] => this.parts;
}

/** Left of the charts: the drawing tools. On phones the shell shows it as a bar that scrolls sideways. */
export const leftToolbar = new ToolbarSlot();

/** Under the charts, over the whole width: the bar of a replay. */
export const chartStrip = new ToolbarSlot();
