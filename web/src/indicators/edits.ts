import { editPanes } from '../chart/commands';
import { MAIN } from '../chart/panes';
import type { IndicatorInstance, IndicatorScale } from '../chart/state';
import { t } from '../core/i18n';
import { defaultProps } from '../features/strategy/defaults';
import type { StrategyProps } from '../features/strategy/types';
import { defaultsOf } from './defaults';
import { indicatorPane, MOST_INDICATORS, type IndicatorEdits, type MoveTarget, type TablePlace } from './manager-edits';
import { changedValues, isNative, nativeDef, nativeValues } from './native/registry';
import { BARS, type OrderStep } from './order';
import { applyStack, canMoveInStack, moveInStack } from './order-edits';
import { dependents, withoutKeys } from './sources';
import type { ItemStyle } from './styles';

// What commands and forms do to the indicators of a chart, each as one undo step. It comes with the later part: the
// first picture needs only what manager-edits.ts has.

/** Adds an indicator from the catalogue; returns its key. */
export function add(m: IndicatorEdits, info: { id: string; name: string }, over: Partial<IndicatorInstance> = {}): string | null {
  if (m.list().length >= MOST_INDICATORS) return null;
  const key = m.newKey();
  m.pendingNames.set(key, info.name);
  const first = nativeDef(info.id)?.initial?.(m.c);
  const props = defaultProps(info.id);
  const initial = { ...(first ? { inputs: first } : {}), ...(props ? { strategy: props } : {}) };
  const step = m.edit(t('ind.undo.add', { name: info.name }), (l) => [
    ...l,
    { id: info.id, visible: true, ...initial, ...defaultsOf(info.id), ...over, key },
  ]);
  if (step) m.fresh.set(key, step);
  return key;
}

/** Takes along what is worked out from the removed ones. */
export function remove(m: IndicatorEdits, keys: string[]): void {
  const all = [...keys, ...dependents(m.list(), keys)];
  const names = all.map((k) => m.title(k)).join(', ');
  m.edit(t('ind.undo.remove', { name: names }), (l) => withoutKeys(l, all));
}

/** A script that is deleted leaves the chart, without a step to undo. */
export function scriptDeleted(m: IndicatorEdits, id: string): void {
  const rest = m.list().filter((i) => i.id !== id);
  if (rest.length === m.list().length) return;
  m.apply(rest);
  m.c.changed();
}

export function patch(m: IndicatorEdits, key: string, label: string, p: Partial<IndicatorInstance>): void {
  m.edit(`${label}: ${m.title(key)}`, (l) => l.map((i) => (i.key === key ? prune({ ...i, ...p }) : i)));
}

export function setVisible(m: IndicatorEdits, keys: string[], visible: boolean): void {
  const label = t(visible ? 'ind.show' : 'ind.hide');
  m.edit(label, (l) => l.map((i) => (keys.includes(i.key) ? { ...i, visible } : i)));
}

export function setInputs(m: IndicatorEdits, key: string, inputs: Record<string, unknown> | undefined): void {
  patch(m, key, t('ind.settings'), { inputs });
}

/** Properties of a strategy over the script's own; undefined goes back to those. */
export function setStrategy(m: IndicatorEdits, key: string, strategy: StrategyProps | undefined): void {
  patch(m, key, t('strategy.properties'), { strategy });
}

/** Back to what the script itself says: inputs, look and interval. */
export function resetSettings(m: IndicatorEdits, key: string): void {
  patch(m, key, t('ind.reset'), { inputs: undefined, sources: undefined, styles: undefined, tables: undefined, calcTf: undefined, waitClose: undefined, layer: undefined, scale: undefined, axis: undefined });
}

/** Changes options of a native indicator, as one step. */
export function setOptions(m: IndicatorEdits, key: string, patch: Record<string, unknown>): void {
  const inst = m.get(key);
  if (inst) setInputs(m, key, changedValues(inst.id, { ...nativeValues(inst.id, inst.inputs), ...patch }));
}

export function setScale(m: IndicatorEdits, key: string, scale: IndicatorScale, axis?: string): void {
  patch(m, key, t('ind.pinScale'), { scale: scale === m.declaredScale(key) && !axis ? undefined : scale, axis: axis || undefined });
}

/** Changes the drawing order of an indicator, or of the main series (BARS). */
export function reorder(m: IndicatorEdits, key: string, step: OrderStep): void {
  const stack = moveInStack(m.stack(key === BARS ? MAIN : m.paneOf(key)), key, step);
  m.edit(t('ind.order'), (l) => applyStack(l, stack));
}

export function canReorder(m: IndicatorEdits, key: string, step: OrderStep): boolean {
  const stack = m.stack(key === BARS ? MAIN : m.paneOf(key));
  // Those computed in the browser are drawn behind or in front of all series, never between two.
  if (isNative(m.get(key)?.id)) return step === (stack.indexOf(key) < stack.indexOf(BARS) ? 'front' : 'back');
  return canMoveInStack(stack, key, step);
}

/** Where the tables of its script are to be seen. */
export function tablesAt(m: IndicatorEdits, key: string): TablePlace {
  const i = m.get(key);
  return i?.styles?.items?.tables?.visible === false ? 'hidden' : (i?.tables ?? 'chart');
}

export function setTables(m: IndicatorEdits, key: string, to: TablePlace): void {
  const { tables: _, ...items } = m.get(key)?.styles?.items ?? {};
  if (to === 'hidden') (items as Record<string, ItemStyle>).tables = { visible: false };
  const styles = prune({ ...m.get(key)?.styles, items: Object.keys(items).length > 0 ? items : undefined });
  patch(m, key, t(`ind.tables.${to}`), { styles: Object.keys(styles).length > 0 ? styles : undefined, ...(to === 'hidden' ? {} : { tables: to === 'below' ? to : undefined }) });
}

export function setIntervals(m: IndicatorEdits, key: string, intervals: IndicatorInstance['intervals']): void {
  patch(m, key, t('ind.intervals'), { intervals, spans: undefined });
}

/** Is there anything else in its pane? */
export const sharesPane = (m: IndicatorEdits, key: string): boolean => m.paneOf(key) === MAIN || m.list().some((i) => i.key !== key && m.paneOf(i.key) === m.paneOf(key));

/** Panes the indicator could be moved to. */
export function canMove(m: IndicatorEdits, key: string, to: MoveTarget): boolean {
  if (isNative(m.get(key)?.id)) return false;
  const ids = m.c.panes.ids();
  const at = ids.indexOf(m.paneOf(key));
  if (to === 'above') return at > 0;
  if (to === 'below') return at >= 0 && at < ids.length - 1;
  if (to === 'new' || to === 'newAbove') return sharesPane(m, key) || at === 0;
  return ids.includes(to) && ids[at] !== to;
}

export function moveTo(m: IndicatorEdits, key: string, to: MoveTarget): void {
  if (!canMove(m, key, to)) return;
  const ids = m.c.panes.ids();
  const at = ids.indexOf(m.paneOf(key));
  let pane = to === 'above' ? ids[at - 1] : to === 'below' ? ids[at + 1] : to;
  const fresh = to === 'new' || to === 'newAbove';
  if (fresh) pane = freshPane(m, key);
  patch(m, key, t('ind.move'), { pane });
  if (!fresh) return;
  // Next to the pane it came from; new panes appear at the bottom.
  const goal = m.c.panes.index(ids[at]) + (to === 'new' ? 1 : 0);
  while (m.c.panes.index(pane) > goal && m.c.panes.canMove(pane, -1)) m.c.panes.move(pane, -1);
}

function freshPane(m: IndicatorEdits, key: string): string {
  const ids = m.c.panes.ids();
  let pane = indicatorPane(key);
  for (let n = 2; ids.includes(pane); n++) pane = `${indicatorPane(key)}-${n}`;
  return pane;
}

/** Into a pane of its own over or under another one; one that has its pane to itself takes that along. */
export function moveBeside(m: IndicatorEdits, key: string, beside: string, below: boolean): void {
  if (isNative(m.get(key)?.id)) return;
  const { panes } = m.c;
  const order = (mine: string): string[] => panes.ids().filter((id) => id !== mine).flatMap((id) => (id !== beside ? [id] : below ? [id, mine] : [mine, id]));
  const own = m.paneOf(key);
  if (!sharesPane(m, key)) return editPanes(m.c, 'ind.move', () => panes.arrange(order(own)));
  const pane = freshPane(m, key);
  patch(m, key, t('ind.move'), { pane });
  panes.arrange(order(pane));
}

/** Puts everything in a pane into its neighbour. */
export function mergePane(m: IndicatorEdits, pane: string, dir: -1 | 1): void {
  const to = neighbour(m, pane, dir);
  if (!to || pane === MAIN) return;
  m.edit(t('ind.merge'), (l) => l.map((i) => (m.paneOf(i.key) === pane ? { ...i, pane: to } : i)));
}

export function neighbour(m: IndicatorEdits, pane: string, dir: -1 | 1): string | undefined {
  const ids = m.c.panes.ids();
  return ids.includes(pane) ? ids[ids.indexOf(pane) + dir] : undefined;
}

const prune = <T extends object>(o: T): T => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;
