import type { ChartController } from '../chart/controller';
import type { IndicatorInstance, IndicatorScale } from '../chart/state';
import { deepEqual } from '../core/equal';
import { t } from '../core/i18n';
import type { UndoEntry } from '../core/undo';
import { stackOf } from './order';

export const MOST_INDICATORS = 25;
export const indicatorPane = (key: string): string => `ind:${key}`;

/** Over the bars, in the panel for what scripts write, or nowhere */
export type TablePlace = 'chart' | 'below' | 'hidden';
/** 'new': a pane below the present one, 'newAbove': above it; else the id of a pane */
export type MoveTarget = 'above' | 'below' | 'new' | 'newAbove' | string;

/** One that is recorded; what a redo brings back can still be completed. */
export interface Step {
  after: IndicatorInstance[];
}

/** A chart's list of indicators and its undo steps; what is done to it is in edits.ts. */
export abstract class IndicatorEdits {
  // `c`, `pendingNames`, `fresh` and `newKey` are for edits.ts too, and for nobody else.
  c!: ChartController;
  readonly pendingNames = new Map<string, string>();

  abstract list(): IndicatorInstance[];
  abstract title(key: string): string;
  abstract paneOf(key: string): string;
  abstract declaredScale(key: string): IndicatorScale;
  protected abstract names(): Map<string, string>;
  abstract apply(list: readonly IndicatorInstance[], names?: Map<string, string>, skipRun?: boolean): void;

  get(key: string): IndicatorInstance | undefined {
    return this.list().find((i) => i.key === key);
  }

  /** Just added and not drawn yet, with the step that added them */
  readonly fresh = new Map<string, Step>();

  /** Runs one change of the list and records it. */
  edit(label: string, fn: (list: IndicatorInstance[]) => IndicatorInstance[]): Step | undefined {
    const before = this.list();
    const names = this.names();
    const after = fn(before);
    if (deepEqual(before, after)) return undefined;
    const step: Step = { after };
    const { panes } = this.c;
    const look = () => ({ order: panes.ids(), heights: panes.snapshot() });
    const was = look();
    this.apply(after);
    for (const [k, v] of this.names()) names.set(k, v);
    // A pane that comes back has to stand where it was, as high as it was.
    const go = (list: IndicatorInstance[], to: ReturnType<typeof look>): void => {
      panes.restore(to.heights);
      this.apply(list, names);
      panes.arrange(to.order);
      this.c.changed();
    };
    let then = was;
    this.c.undo.push({
      label,
      undo: () => {
        then = look();
        go(before, was);
      },
      redo: () => go(step.after, then),
    });
    this.c.changed();
    return step;
  }

  /** Changes one indicator again and again, as a single step as long as nothing else was done in between. */
  session(key: string): (next: IndicatorInstance) => void {
    let step: Step | undefined;
    let entry: UndoEntry | undefined;
    return (next) => {
      const change = (l: IndicatorInstance[]): IndicatorInstance[] => l.map((i) => (i.key === key ? next : i));
      if (!step || entry !== this.c.undo.last) {
        step = this.edit(`${t('ind.settings')}: ${this.title(key)}`, change);
        entry = step && this.c.undo.last;
        return;
      }
      step.after = change(this.list());
      this.apply(step.after);
      this.c.changed();
    };
  }

  newKey(): string {
    const used = new Set(this.list().map((i) => i.key));
    let n = used.size + 1;
    while (used.has(`ind-${n}`)) n++;
    return `ind-${n}`;
  }

  /** The scale it uses: the user's choice, else the script's. */
  scaleOf = (key: string): IndicatorScale => this.get(key)?.scale ?? this.declaredScale(key);

  /** Drawing order of a pane, from back to front; BARS is the main series. */
  stack = (pane: string): string[] => stackOf(this.list(), pane, (key) => this.paneOf(key));
}
