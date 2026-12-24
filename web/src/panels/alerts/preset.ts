import type { AlertCondition, AlertNotify, AlertOp, AlertOperand, AlertTrigger } from '../../net/types';
import { companyOf } from './company';
import { ofScript, opsFor, scriptOf, settle, sourceKey, speaks, type Draft } from './draft';
import { eventOf } from './event';
import { isMoving, momentOf } from './format';

/** What an alert does, under a name: all but the price it waits for and the symbol. */
export interface Preset {
  name: string;
  order: number;
  /** Without fixed prices; missing when they belong to one alert only, as a time or a drawing does */
  conditions?: AlertCondition[];
  trigger: AlertTrigger;
  cooldown: number;
  /** Seconds from when it is made, 0 for never; missing when it was a date */
  expires?: number;
  message: string;
  notify: AlertNotify;
}

export const NAME_MOST = 80;
const TRIGGERS: readonly string[] = ['once', 'once_per_bar', 'once_per_bar_close', 'once_per_minute', 'every'];
const LEFT: readonly string[] = ['price', 'plot', 'condition', 'alert', 'order'];
const OPS: readonly AlertOp[] = [...opsFor({ left: { type: 'price' }, op: 'crossing' }), 'fires'];

const record = (v: unknown): Record<string, unknown> | null => (v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const finite = (v: unknown, dflt: number): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : dflt);
const text = (v: unknown): string => (typeof v === 'string' ? v : '');

function readConditions(v: unknown): AlertCondition[] | undefined {
  if (!Array.isArray(v) || v.length === 0 || v.length > 5) return undefined;
  const good = v.every((c) => {
    const left = record(record(c)?.left);
    return left && LEFT.includes(text(left.type)) && (left.type === 'price' || text(left.indicatorId) !== '') && OPS.includes(record(c)?.op as AlertOp);
  });
  return good ? (v as AlertCondition[]) : undefined;
}

/** A document of the server as a preset; null for what is none. */
export function readPreset(data: unknown): Preset | null {
  const d = record(data);
  const name = text(d?.name).slice(0, NAME_MOST);
  if (!d || !name) return null;
  const n = record(d.notify) ?? {};
  const sound = record(n.sound);
  const url = text(record(n.webhook)?.url);
  return {
    name,
    order: finite(d.order, 0),
    conditions: readConditions(d.conditions),
    trigger: TRIGGERS.includes(text(d.trigger)) ? (d.trigger as AlertTrigger) : 'once',
    cooldown: finite(d.cooldown, 60),
    expires: d.expires === undefined ? undefined : finite(d.expires, 0),
    message: text(d.message),
    notify: {
      popup: n.popup !== false,
      push: n.push === true,
      ...(sound && text(sound.id) ? { sound: { id: text(sound.id), seconds: finite(sound.seconds, 0) } } : {}),
      ...(url ? { webhook: { url } } : {}),
      ...(n.loud === true ? { loud: true } : {}),
      ...(n.again === true ? { again: true } : {}),
    },
  };
}

/**
 * A condition without what belongs to one alert: prices, times, drawings. `ownScale` tells whether an
 * indicator has a scale of its own: "RSI above 70" is what a preset is for, "average above 450" is a price.
 */
function strip(c: AlertCondition, ownScale: (id: string) => boolean): AlertCondition | null {
  if (!LEFT.includes(c.left.type)) return null;
  if (speaks(c.left)) return c;
  const numbers = isMoving(c.op) ? c.op.endsWith('_pct') : c.left.type === 'plot' && ownScale(c.left.indicatorId ?? '');
  const side = (o: AlertOperand | undefined): AlertOperand | undefined => (o && ((o.type === 'value' && numbers) || o.type === 'plot' || o.type === 'price') ? o : undefined);
  const { right, right2, ...rest } = c;
  const [a, b] = [side(right), side(right2)];
  return { ...rest, ...(a ? { right: a } : {}), ...(b ? { right2: b } : {}) };
}

/** `expires` as in Preset. */
export function presetOf(d: Draft, name: string, order: number, expires: number | undefined, ownScale: (id: string) => boolean): Preset {
  const conditions = d.conditions.map((c) => strip(c, ownScale));
  return {
    name,
    order,
    ...(conditions.every((c) => c !== null) ? { conditions } : {}),
    trigger: d.trigger,
    cooldown: Number.isFinite(d.cooldown) ? d.cooldown : 60,
    ...(expires === undefined ? {} : { expires }),
    message: d.message,
    notify: d.notify,
  };
}

/** News and companies have their own two triggers: the first time, or each time. */
const paced = (d: Draft): boolean => eventOf(d) !== null || companyOf(d) !== null;

/** The conditions of `d` as the preset has them. What the alert was asked for on, a drawing or a time, stays. */
function conditionsWith(d: Draft, p: Preset, price: number, asked: boolean): AlertCondition[] {
  const from = p.conditions;
  const [own] = d.conditions;
  if (!from || momentOf(d) !== null || paced(d)) return d.conditions;
  const plain = from[0].left.type === 'price';
  // For a whole list a level says nothing; its own choice, a move, does.
  if (d.watchlist && from.some((c) => c.left.type === 'price' && !isMoving(c.op))) return d.conditions;
  const drawn = own.right?.type === 'drawing';
  const other = ofScript(own.left) && (plain || (!asked && sourceKey(from[0].left) !== sourceKey(own.left)));
  if (drawn || other) {
    const { op } = from[0];
    if (from.length > 1 || !plain || isMoving(op) || !opsFor(own).includes(op)) return d.conditions;
    return [settle({ ...own, op }, price), ...d.conditions.slice(1)];
  }
  // The level that is there already is the one that was meant.
  const level = own.left.type === 'price' && !isMoving(own.op) && own.right?.type === 'value' ? (own.right.value ?? price) : price;
  return from.map((c) => {
    // `complete` finds a value for an indicator once it is known what that shows.
    if (c.left.type === 'plot' && !c.right && !isMoving(c.op)) return { ...c, left: { ...scriptOf(c.left), type: 'plot', plot: c.left.plot, plotTitle: c.left.plotTitle } };
    return settle(c, level);
  });
}

/** `asked`: somebody chose it, it is not the one all new alerts begin with. The expiry is up to the editor, which shows it in words. */
export function withPreset(d: Draft, p: Preset, price: number, asked: boolean): Draft {
  return {
    ...d,
    conditions: conditionsWith(d, p, price, asked),
    trigger: !paced(d) ? p.trigger : !asked ? d.trigger : p.trigger === 'once' ? 'once' : 'every',
    cooldown: p.cooldown,
    message: p.message,
    notify: p.notify,
  };
}
