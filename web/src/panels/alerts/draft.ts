import type { Adj, AlertCondition, AlertItem, AlertNotify, AlertOp, AlertOperand, AlertTrigger, AlertUpsertInput, InputSpec } from '../../net/types';
import { deepEqual } from '../../core/equal';
import { companyOf, companyOps, isCompany, settleCompany } from './company';
import { isFlat, twoSided } from './drawings';
import { eventOf, ofScreen } from './event';
import { isPrint, isPrintEvent, printInputs, settlePrint } from './footprint';
import { currentId, sameId } from '../../indicators/other-names';
import { anyLevels } from './fib';
import { CHANNEL, COMPARES, CROSSINGS, isChannel, isMoving, MOVING, momentOf, planOf, timeOf } from './format';
import { isLevel, isSingle, opposite, profileKey } from './level-text';

export const MOST_CONDITIONS = 5;
export const MOST_BARS = 500;

/** What a script offers to alerts. */
export interface ScriptFacts {
  title: string;
  plots: Array<{ index: number; title: string }>;
  conditions: Array<{ index: number; title: string; message?: string }>;
  alertCalls: boolean;
  strategy: boolean;
  inputs: InputSpec[];
  /** Newest value of each plot, by index */
  last: Record<number, number | undefined>;
}

/** An alert while it is edited. */
export interface Draft {
  symbol: string;
  watchlist: string;
  tf: string;
  session: string;
  /** The older prices it is worked out on, as its chart had them */
  adj: Adj | '';
  conditions: AlertCondition[];
  trigger: AlertTrigger;
  cooldown: number;
  /** Unix seconds; 0 for never */
  expiresAt: number;
  name: string;
  message: string;
  notify: AlertNotify;
}

const SCRIPT = ['plot', 'condition', 'alert', 'order'];
export const ofScript = (o: AlertOperand | undefined): boolean => o !== undefined && SCRIPT.includes(o.type);
/** Sides that say by themselves when they happen */
export const speaks = (o: AlertOperand): boolean => o.type === 'condition' || o.type === 'alert' || o.type === 'order' || isPrintEvent(o);
/** These cannot be joined with other conditions, and set their own pace. */
export const standsAlone = (o: AlertOperand): boolean => o.type === 'alert' || o.type === 'order';
/** No other condition can be beside this one. */
export const isAlone = (c: AlertCondition): boolean => standsAlone(c.left) || c.left.type === 'time' || c.left.type === 'event' || isCompany(c.left) || planOf(c.right) !== null;

const some = (o: object | undefined): boolean => o !== undefined && Object.keys(o).length > 0;
/** Which script an operand is of, and with which settings. */
export const scriptOf = (o: Pick<AlertOperand, 'indicatorId' | 'inputs' | 'strategy'>): Pick<AlertOperand, 'indicatorId' | 'inputs' | 'strategy'> => ({
  indicatorId: o.indicatorId,
  ...(some(o.inputs) ? { inputs: o.inputs } : {}),
  ...(some(o.strategy) ? { strategy: o.strategy } : {}),
});
type OnChart = { id: string; inputs?: object; strategy?: object; sources?: object; calcTf?: string };
/** The server judges a script on the prices of the alert's own interval: not one that reads another indicator, or a longer interval. */
export const isPlain = (i: Pick<OnChart, 'sources' | 'calcTf'>): boolean => !some(i.sources) && !i.calcTf;
/** Is it the indicator `i` of a chart, with the same settings? */
export const isOf = (o: AlertOperand, i: OnChart): boolean =>
  isPlain(i) && sameId(i.id, o.indicatorId) && deepEqual(i.inputs ?? {}, o.inputs ?? {}) && deepEqual(i.strategy ?? {}, o.strategy ?? {});

/** Names a source in the select: the same indicator with other inputs is another one. */
export function sourceKey(o: AlertOperand): string {
  if (o.type === 'drawing') return `drawing:${o.drawing?.docId ?? ''}/${o.drawing?.id ?? ''}`;
  if (isLevel(o)) return profileKey(o);
  if (isPrint(o)) return /^(poc|vah|val)$/.test(printInputs(o).figure) ? 'footprint:price' : 'footprint';
  if (o.type === 'event') return `event:${o.event?.kind ?? ''}`;
  if (!ofScript(o)) return o.type;
  const text = (v: object | undefined): string => (some(v) ? JSON.stringify(Object.entries(v ?? {}).sort(([a], [b]) => a.localeCompare(b))) : '');
  return `script:${currentId(o.indicatorId ?? '')}${text(o.inputs)}${some(o.strategy) ? `|${text(o.strategy)}` : ''}`;
}

/** The operators that go with the two sides. */
export function opsFor(c: AlertCondition): AlertOp[] {
  if (speaks(c.left)) return ['fires'];
  if (c.left.type === 'time') return ['reaches'];
  if (c.left.type === 'event') return ['happens'];
  if (isCompany(c.left)) return companyOps(c.left);
  if (planOf(c.right)) return ['crossing'];
  if (c.right?.type === 'drawing' && twoSided(c.right.drawing)) return [...CHANNEL];
  if (isSingle(c.right)) return [...CROSSINGS];
  return isLevel(c.right) || isPrint(c.right) ? [...COMPARES, ...CHANNEL] : [...COMPARES, ...CHANNEL, ...MOVING];
}

const number = (value: number): AlertOperand => ({ type: 'value', value });

/** The next full hour that is not too near */
export const nextHour = (now = Date.now() / 1000): number => Math.ceil((now + 300) / 3600) * 3600;

/** Fills in and takes away sides so that the condition says something after its operator or a side changed. */
export function settle(c: AlertCondition, price: number): AlertCondition {
  if (c.left.type === 'event') return { left: c.left, op: 'happens' };
  if (isCompany(c.left)) return settleCompany(c);
  if (isPrintEvent(c.left)) return { left: c.left, op: 'fires' };
  if (speaks(c.left)) return { left: c.left, op: 'fires', ...(c.tf ? { tf: c.tf } : {}) };
  if ([c.left, c.right, c.right2].some(isPrint)) c = settlePrint(c);
  if (c.left.type === 'time') return { left: { type: 'time' }, op: 'reaches', right: timeOf(c.right) === null ? { type: 'time', at: nextHour() } : c.right };
  const out: AlertCondition = { ...c };
  if (out.op === 'fires' || out.op === 'reaches' || out.op === 'happens') out.op = 'crossing';
  if (planOf(out.right)) {
    // Only the price itself is watched at the prices of a position.
    if (out.left.type === 'price' && !out.left.field) return { left: out.left, op: 'crossing', right: out.right };
    // One of its levels is a line like any other.
    const on = out.right?.drawing;
    out.right = on && anyLevels(on) ? { type: 'drawing', drawing: { ...on, levels: undefined } } : undefined;
  }
  if (timeOf(out.right) !== null) out.right = undefined;
  // The levels of a profile are prices.
  if (out.left.type !== 'price') for (const side of ['right', 'right2'] as const) if (isLevel(out[side])) delete out[side];
  if (isSingle(out.right) && !CROSSINGS.includes(out.op)) out.op = 'crossing';
  const wide = out.right?.type === 'drawing' && twoSided(out.right.drawing);
  if (wide && !isChannel(out.op)) out.op = 'entering';
  if (isMoving(out.op)) {
    if (out.right?.type !== 'value' || !((out.right.value ?? 0) > 0)) {
      out.right = number(out.op.endsWith('_pct') ? 1 : Number((Math.abs(price) * 0.01 || 1).toPrecision(2)));
    }
    delete out.right2;
    out.bars = out.bars ?? 10;
    return out;
  }
  delete out.bars;
  out.right ??= number(price);
  if (isChannel(out.op) && isLevel(out.right)) out.right2 ??= opposite(out.right);
  if (isChannel(out.op) && !wide) {
    const v = out.right.type === 'value' ? (out.right.value ?? price) : price;
    out.right2 ??= number(Number((v * 1.01).toPrecision(6)));
  } else delete out.right2;
  return out;
}

/** The condition with another operator; its value is set anew when it would mean something else. */
export function changeOp(c: AlertCondition, op: AlertOp, price: number): AlertCondition {
  const from = { ...c, op };
  // An amount is no price, and a percentage is neither.
  const kind = (o: AlertOp): string => (isMoving(o) ? (o.endsWith('_pct') ? 'percent' : 'amount') : 'level');
  if (kind(c.op) !== kind(op) && (isMoving(op) || c.right?.type === 'value')) from.right = undefined;
  return settle(from, price);
}

/** Do its sides need bars of a certain size? */
export function needsBars(conditions: readonly AlertCondition[]): boolean {
  return conditions.some(
    (c) => isMoving(c.op) || [c.left, c.right, c.right2].some((o) => ofScript(o) || isPrint(o) || (o?.type === 'drawing' && o.drawing !== undefined && !isFlat(o.drawing))),
  );
}

export const perBar = (t: AlertTrigger): boolean => t === 'once_per_bar' || t === 'once_per_bar_close';

/** The interval matters: for what is judged, or for when it may fire again. */
export const showsTf = (d: Pick<Draft, 'conditions' | 'trigger'>): boolean => momentOf(d) === null && eventOf(d) === null && companyOf(d) === null && (needsBars(d.conditions) || perBar(d.trigger));

/** i18n key of what is missing, or null. */
export function problemOf(d: Draft, now: number, paused = false, ended = false): string | null {
  const event = eventOf(d);
  if (ofScreen(event) && !event?.flow) return 'alert.event.noScreen';
  if (!d.watchlist && !d.symbol.trim() && !event?.flow) return 'alert.err.symbol';
  if (event?.kind === 'earnings' && event.days === undefined) return 'alert.err.value';
  const at = momentOf(d);
  if (at !== null && !(at > 0)) return 'alert.err.time';
  if (at !== null && at <= now && !paused) return 'alert.err.past';
  for (const c of d.conditions) {
    for (const o of [c.left, c.right, c.right2]) {
      if (o?.type === 'value' && !Number.isFinite(o.value)) return 'alert.err.value';
      if (o && (o.type === 'plot' || o.type === 'condition') && o.plot === undefined) return 'alert.err.plot';
    }
    if (isMoving(c.op) && !((c.right?.value ?? 0) > 0)) return 'alert.err.amount';
  }
  if (ended && !paused) return 'alert.err.ended';
  if (at === null && d.expiresAt > 0 && d.expiresAt <= now) return 'alert.err.expires';
  if (d.notify.webhook && !/^https?:\/\/\S+$/i.test(d.notify.webhook.url.trim())) return 'alert.err.webhook';
  return null;
}

export function draftOf(a: AlertItem): Draft {
  return {
    symbol: a.symbol,
    watchlist: a.watchlist ?? '',
    tf: a.tf ?? '',
    session: a.session ?? '',
    adj: a.adj ?? '',
    conditions: a.conditions,
    trigger: a.trigger,
    cooldown: a.cooldownSec ?? 0,
    expiresAt: a.expiresAt ?? 0,
    name: a.name,
    message: a.message,
    notify: a.notify,
  };
}

/** What the server gets; `before` is the alert that is edited. */
export function inputOf(d: Draft, before?: AlertItem): AlertUpsertInput {
  const alone = standsAlone(d.conditions[0].left);
  const timed = momentOf(d) !== null;
  const event = eventOf(d);
  const company = companyOf(d);
  const { webhook } = d.notify;
  const input: AlertUpsertInput = {
    name: d.name.trim(),
    symbol: d.watchlist || event?.flow ? '' : d.symbol.trim(),
    watchlist: event?.flow ? '' : d.watchlist,
    tf: showsTf(d) ? d.tf : '',
    session: d.watchlist || timed || event || company ? '' : d.session,
    adj: d.watchlist || timed || event || company ? '' : d.adj,
    conditions: d.conditions,
    trigger: timed ? 'once' : alone || ((event || company) && d.trigger !== 'once') ? 'every' : d.trigger,
    // Of a company the editor has no field for it: what was set by other means stays.
    cooldownSec: company ? (before && companyOf(before) ? (before.cooldownSec ?? 0) : 0) : !alone && !timed && !event && d.trigger === 'every' ? Math.max(0, Math.round(d.cooldown)) : 0,
    expiresAt: timed ? 0 : d.expiresAt,
    message: d.message,
    notify: { ...d.notify, webhook: webhook?.url.trim() ? { url: webhook.url.trim() } : undefined },
  };
  if (!before) return { ...input, enabled: true };
  // One that has fired or run out starts afresh; a paused one stays paused.
  return { ...input, enabled: before.status !== 'paused' };
}

/** Puts text where the caret is; gives the new text and the place after it. */
export function insertAt(text: string, from: number, to: number, add: string): { text: string; caret: number } {
  const before = text.slice(0, from);
  const gap = before && !/\s$/.test(before) ? ' ' : '';
  return { text: before + gap + add + text.slice(to), caret: from + gap.length + add.length };
}

export const EXPIRY_CHOICES: ReadonlyArray<{ id: string; seconds: number }> = [
  { id: '1h', seconds: 3600 },
  { id: '4h', seconds: 4 * 3600 },
  { id: '1d', seconds: 86400 },
  { id: '1w', seconds: 7 * 86400 },
  { id: '1mo', seconds: 30 * 86400 },
  { id: '3mo', seconds: 91 * 86400 },
  { id: '1y', seconds: 365 * 86400 },
];

/**
 * Picks a plot for sources that were just chosen, once it is known what they offer, and a value to
 * compare with. `facts` gives null while they are being read. Returns the same object when there is nothing to do.
 */
export function complete(c: AlertCondition, facts: (o: AlertOperand) => ScriptFacts | null, price: number): AlertCondition {
  const choose = (o: AlertOperand, left: boolean): AlertOperand => {
    if ((o.type !== 'plot' && o.type !== 'condition') || o.plot !== undefined) return o;
    const f = facts(o);
    if (!f) return o;
    const base = scriptOf(o);
    // Of a strategy one wants to hear about its orders first.
    if (left && f.strategy) return { type: 'order', ...base };
    // The same plot twice would never cross itself.
    const other = !left && c.left.type === 'plot' && sourceKey(c.left) === sourceKey(o) ? c.left.plot : undefined;
    const plot = f.plots.find((p) => p.index !== other) ?? f.plots[0];
    if (plot) return { type: 'plot', ...base, plot: plot.index, plotTitle: plot.title };
    if (!left) return o;
    if (f.conditions[0]) return { type: 'condition', ...base, plot: f.conditions[0].index, plotTitle: f.conditions[0].title };
    return f.alertCalls ? { type: 'alert', ...base } : o;
  };
  let out = c;
  for (const side of ['left', 'right', 'right2'] as const) {
    const o = out[side];
    const next = o && choose(o, side === 'left');
    if (next !== o) out = { ...out, [side]: next };
  }
  if (out.left.type === 'event') return out.op === 'happens' ? out : settle(out, price);
  if (isCompany(out.left)) {
    const next = settleCompany(out);
    return deepEqual(next, out) ? out : next;
  }
  if (speaks(out.left)) return out.op === 'fires' ? out : settle(out, price);
  if (out.left.type === 'time' || out.op === 'reaches') return out.left.type === 'time' && timeOf(out.right) !== null && out.op === 'reaches' ? out : settle(out, price);
  if (out.right && (!isChannel(out.op) || out.right2 || twoSided(out.right.drawing))) return out;
  if (out.left.type !== 'plot') return settle(out, price);
  const last = out.left.plot === undefined ? undefined : facts(out.left)?.last[out.left.plot];
  return out.left.plot === undefined ? out : settle(out, last === undefined ? 0 : Number(last.toPrecision(6)));
}
