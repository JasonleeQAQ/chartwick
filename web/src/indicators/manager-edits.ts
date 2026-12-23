import type { ChartController } from '../chart/controller';
import { MAIN } from '../chart/panes';
import type { IndicatorInstance, IndicatorScale } from '../chart/state';
import { deepEqual } from '../core/equal';
import { t } from '../core/i18n';
import type { UndoEntry } from '../core/undo';
import { defaultProps } from '../features/strategy/defaults';
import type { StrategyProps } from '../features/strategy/types';
import { isNative, changedValues, nativeDef, nativeValues } from './native/registry';
import { applyStack, BARS, canMoveInStack, moveInStack, stackOf, type OrderStep } from './order';
import { dependents, withoutKeys } from './sources';
import { defaultsOf } from './defaults';
import type { ItemStyle } from './styles';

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

/** What the user can do to a chart's list of indicators. Every change is one undo step. */
export abstract class IndicatorEdits {
  protected c!: ChartController;
  protected readonly pendingNames = new Map<string, string>();

  abstract list(): IndicatorInstance[];
  abstract title(key: string): string;
  abstract paneOf(key: string): string;
  protected abstract declaredScale(key: string): IndicatorScale;
  protected abstract names(): Map<string, string>;
  abstract apply(list: readonly IndicatorInstance[], names?: Map<string, string>, skipRun?: boolean): void;

  get(key: string): IndicatorInstance | undefined {
    return this.list().find((i) => i.key === key);
  }

  /** Just added and not drawn yet, with the step that added them */
  protected readonly fresh = new Map<string, Step>();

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

  protected newKey(): string {
    const used = new Set(this.list().map((i) => i.key));
    let n = used.size + 1;
    while (used.has(`ind-${n}`)) n++;
    return `ind-${n}`;
  }

  /** Adds an indicator from the catalogue; returns its key. */
  add(info: { id: string; name: string }, over: Partial<IndicatorInstance> = {}): string | null {
    if (this.list().length >= MOST_INDICATORS) return null;
    const key = this.newKey();
    this.pendingNames.set(key, info.name);
    const first = nativeDef(info.id)?.initial?.(this.c);
    const props = defaultProps(info.id);
    const initial = { ...(first ? { inputs: first } : {}), ...(props ? { strategy: props } : {}) };
    const step = this.edit(t('ind.undo.add', { name: info.name }), (l) => [
      ...l,
      { id: info.id, visible: true, ...initial, ...defaultsOf(info.id), ...over, key },
    ]);
    if (step) this.fresh.set(key, step);
    return key;
  }

  /** Takes along what is worked out from the removed ones. */
  remove(keys: string[]): void {
    const all = [...keys, ...dependents(this.list(), keys)];
    const names = all.map((k) => this.title(k)).join(', ');
    this.edit(t('ind.undo.remove', { name: names }), (l) => withoutKeys(l, all));
  }

  patch(key: string, label: string, p: Partial<IndicatorInstance>): void {
    this.edit(`${label}: ${this.title(key)}`, (l) => l.map((i) => (i.key === key ? prune({ ...i, ...p }) : i)));
  }

  setVisible(keys: string[], visible: boolean): void {
    const label = t(visible ? 'ind.show' : 'ind.hide');
    this.edit(label, (l) => l.map((i) => (keys.includes(i.key) ? { ...i, visible } : i)));
  }

  setInputs(key: string, inputs: Record<string, unknown> | undefined): void {
    this.patch(key, t('ind.settings'), { inputs });
  }

  /** Properties of a strategy over the script's own; undefined goes back to those. */
  setStrategy(key: string, strategy: StrategyProps | undefined): void {
    this.patch(key, t('strategy.properties'), { strategy });
  }

  /** Back to what the script itself says: inputs, look and interval. */
  resetSettings(key: string): void {
    this.patch(key, t('ind.reset'), { inputs: undefined, sources: undefined, styles: undefined, tables: undefined, calcTf: undefined, waitClose: undefined, layer: undefined, scale: undefined, axis: undefined });
  }

  /** Changes options of a native indicator, as one step. */
  setOptions(key: string, patch: Record<string, unknown>): void {
    const inst = this.get(key);
    if (inst) this.setInputs(key, changedValues(inst.id, { ...nativeValues(inst.id, inst.inputs), ...patch }));
  }

  /** The scale it uses: the user's choice, else the script's. */
  scaleOf = (key: string): IndicatorScale => this.get(key)?.scale ?? this.declaredScale(key);

  setScale(key: string, scale: IndicatorScale, axis?: string): void {
    this.patch(key, t('ind.pinScale'), { scale: scale === this.declaredScale(key) && !axis ? undefined : scale, axis: axis || undefined });
  }

  /** Drawing order of a pane, from back to front; BARS is the main series. */
  stack = (pane: string): string[] => stackOf(this.list(), pane, (key) => this.paneOf(key));

  /** Changes the drawing order of an indicator, or of the main series (BARS). */
  reorder(key: string, step: OrderStep): void {
    const stack = moveInStack(this.stack(key === BARS ? MAIN : this.paneOf(key)), key, step);
    this.edit(t('ind.order'), (l) => applyStack(l, stack));
  }

  canReorder(key: string, step: OrderStep): boolean {
    const stack = this.stack(key === BARS ? MAIN : this.paneOf(key));
    // Those computed in the browser are drawn behind or in front of all series, never between two.
    if (isNative(this.get(key)?.id)) return step === (stack.indexOf(key) < stack.indexOf(BARS) ? 'front' : 'back');
    return canMoveInStack(stack, key, step);
  }

  /** Where the tables of its script are to be seen. */
  tablesAt(key: string): TablePlace {
    const i = this.get(key);
    return i?.styles?.items?.tables?.visible === false ? 'hidden' : (i?.tables ?? 'chart');
  }

  setTables(key: string, to: TablePlace): void {
    const { tables: _, ...items } = this.get(key)?.styles?.items ?? {};
    if (to === 'hidden') (items as Record<string, ItemStyle>).tables = { visible: false };
    const styles = prune({ ...this.get(key)?.styles, items: Object.keys(items).length > 0 ? items : undefined });
    this.patch(key, t(`ind.tables.${to}`), { styles: Object.keys(styles).length > 0 ? styles : undefined, ...(to === 'hidden' ? {} : { tables: to === 'below' ? to : undefined }) });
  }

  setIntervals(key: string, intervals: IndicatorInstance['intervals']): void {
    this.patch(key, t('ind.intervals'), { intervals, spans: undefined });
  }

  /** Panes the indicator could be moved to. */
  canMove(key: string, to: MoveTarget): boolean {
    if (isNative(this.get(key)?.id)) return false;
    const ids = this.c.panes.ids();
    const at = ids.indexOf(this.paneOf(key));
    if (to === 'above') return at > 0;
    if (to === 'below') return at >= 0 && at < ids.length - 1;
    if (to === 'new' || to === 'newAbove') return this.list().some((i) => i.key !== key && this.paneOf(i.key) === this.paneOf(key)) || at === 0;
    return ids.includes(to) && ids[at] !== to;
  }

  moveTo(key: string, to: MoveTarget): void {
    if (!this.canMove(key, to)) return;
    const ids = this.c.panes.ids();
    const at = ids.indexOf(this.paneOf(key));
    let pane = to === 'above' ? ids[at - 1] : to === 'below' ? ids[at + 1] : to;
    const fresh = to === 'new' || to === 'newAbove';
    if (fresh) {
      pane = indicatorPane(key);
      for (let n = 2; ids.includes(pane); n++) pane = `${indicatorPane(key)}-${n}`;
    }
    this.patch(key, t('ind.move'), { pane });
    if (!fresh) return;
    // Next to the pane it came from; new panes appear at the bottom.
    const goal = this.c.panes.index(ids[at]) + (to === 'new' ? 1 : 0);
    while (this.c.panes.index(pane) > goal && this.c.panes.canMove(pane, -1)) this.c.panes.move(pane, -1);
  }

  /** Puts everything in a pane into its neighbour. */
  mergePane(pane: string, dir: -1 | 1): void {
    const to = this.neighbour(pane, dir);
    if (!to || pane === MAIN) return;
    this.edit(t('ind.merge'), (l) => l.map((i) => (this.paneOf(i.key) === pane ? { ...i, pane: to } : i)));
  }

  neighbour(pane: string, dir: -1 | 1): string | undefined {
    const ids = this.c.panes.ids();
    return ids.includes(pane) ? ids[ids.indexOf(pane) + dir] : undefined;
  }
}

const prune = <T extends object>(o: T): T => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;
