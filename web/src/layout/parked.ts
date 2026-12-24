import type { UndoEntry, UndoStack } from '../core/undo';
import type { ChartCellState } from '../chart/state';

/** What this needs of a cell; the real one is in cell.ts. */
export interface Parkable {
  readonly id: string;
  snapshot(): ChartCellState;
  destroy(): void;
}

/** What this needs of the workspace */
export interface Place<C extends Parkable> {
  cells: C[];
  spare: ChartCellState[];
  readonly undo: UndoStack;
}

/** So many charts out of sight go on living for a step back. */
const MOST = 8;

interface Step<C> {
  cells: readonly C[];
  entry: UndoEntry;
}

/**
 * Charts that were closed and can come back. They stay as they are, only out of the page: so the steps before, which are about
 * them, still fit when one goes back that far. A chart is let go when no step is left that could bring it back.
 */
export class Parked<C extends Parkable> {
  private readonly steps = new Set<Step<C>>();

  constructor(private readonly at: Place<C>) {}

  private readonly all = (): Set<C> => new Set(Array.from(this.steps).flatMap((s) => s.cells.filter((c) => !this.at.cells.includes(c))));
  find = (id: string): C | undefined => Array.from(this.all()).find((c) => c.id === id);
  ids = (): string[] => Array.from(this.all(), (c) => c.id);

  /** Records a step that has taken these cells away, or put them there. */
  push(cells: readonly C[], entry: UndoEntry): void {
    const step: Step<C> = {
      cells,
      entry: {
        ...entry,
        drop: () => {
          this.steps.delete(step);
          const kept = this.all();
          for (const c of cells) if (!kept.has(c) && !this.at.cells.includes(c)) c.destroy();
        },
      },
    };
    this.steps.add(step);
    this.at.undo.push(step.entry);
    for (const s of this.steps) {
      if (this.all().size <= MOST) break;
      this.at.undo.forget(s.entry);
    }
  }
}

/** The cells with those that come back where they were, as far as that place is still there. */
export function putBack<C>(now: readonly C[], before: readonly C[], back: readonly C[]): C[] {
  const out = now.slice();
  before.forEach((c, i) => {
    if (back.includes(c) && !out.includes(c)) out.splice(Math.min(i, out.length), 0, c);
  });
  return out;
}
