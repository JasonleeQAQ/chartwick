import { charts } from '../../chart/host';
import { zoneName } from '../../chart/zones';
import { formatPrice, shortSymbol } from '../../core/format';
import { t } from '../../core/i18n';
import { formatDateTime, formatLocal, type Zone } from '../../core/time';
import { catalog } from '../../indicators/catalog';
import type { AlertCondition, AlertDelivery, AlertItem, AlertLogEntry, AlertOp, AlertOperand, AlertUpsertInput } from '../../net/types';
import { companyText, isCompany } from './company';
import { eventText, flowNameOf, subjectOf } from './event';
import { levelText } from './level-text';
import './messages';
import { watchlists } from '../watchlist/service';

export const CROSSINGS: readonly AlertOp[] = ['crossing', 'crossing_up', 'crossing_down'];
export const CHANNEL: readonly AlertOp[] = ['entering', 'exiting', 'inside', 'outside'];
export const MOVING: readonly AlertOp[] = ['moving_up', 'moving_down', 'moving_up_pct', 'moving_down_pct'];
export const COMPARES: readonly AlertOp[] = [...CROSSINGS, 'greater', 'less'];

export const isChannel = (op: AlertOp): boolean => CHANNEL.includes(op);
export const isMoving = (op: AlertOp): boolean => MOVING.includes(op);

/** Zone of the chart in use: a time an alert waits for reads as on its axis. */
export const zoneNow = (c = charts.active()): Zone => c?.zone() ?? 'local';

/** '2026-12-18 09:30', with its zone where that is not the one of this device */
export const timeText = (sec: number, zone = zoneNow()): string => `${formatDateTime(sec, { zone })}${zone === 'local' ? '' : ` (${zoneName(zone)})`}`;

/** The time a side of a condition stands for, null for all that is none. */
export const timeOf = (o: AlertOperand | undefined): number | null =>
  o?.type === 'time' ? (o.at ?? 0) : o?.drawing?.shape === 'time' ? (o.drawing.points[0]?.t ?? 0) : null;

/** The time an alert waits for; null when it waits for something else. */
export const momentOf = (a: Pick<AlertItem, 'conditions'>): number | null => (a.conditions[0]?.left.type === 'time' ? timeOf(a.conditions[0].right) : null);

/** Its time is over: it cannot be switched on before it has another one. */
export const isPast = (a: Pick<AlertItem, 'conditions'>): boolean => {
  const at = momentOf(a);
  return at !== null && at <= Date.now() / 1000;
};

/** The three prices of a position an alert watches at once. */
export const planOf = (o: AlertOperand | undefined): number[] | null => (o?.drawing?.shape === 'plan' ? o.drawing.points.map((p) => p.p) : null);

export const listName = (id: string): string => watchlists.get(id)?.name ?? t('alert.list.gone');

/** Whose alert it is: a symbol without its exchange, or the name of a list. */
export const targetName = (a: Pick<AlertItem, 'symbol' | 'watchlist' | 'conditions'>): string =>
  flowNameOf(a) ?? (a.watchlist ? listName(a.watchlist) : shortSymbol(a.symbol));

export const indicatorName = (id = ''): string => {
  const i = catalog.get(id);
  return i?.short || i?.name || id.replace(/^\w+:/, '');
};

export function drawingName(o: AlertOperand): string {
  const d = o.drawing;
  if (!d) return t('alert.src.drawing');
  const key = `alert.shape.${d.shape ?? 'line'}`;
  const name = t(key);
  if (d.level !== undefined) return `${name} ${d.level}`;
  return d.edge ? `${name} (${t(`alert.edge.${d.edge}`)})` : name;
}

/** One side of a condition in words. */
export function operandText(o: AlertOperand | undefined, withPrice = false): string {
  if (!o) return '';
  switch (o.type) {
    case 'value':
      return formatPrice(o.value ?? NaN);
    case 'price':
      return o.field && o.field !== 'close' ? t(`alert.field.${o.field}`) : withPrice ? t('alert.src.price') : '';
    case 'time':
      return o.at ? timeText(o.at) : '';
    case 'level':
      return levelText(o);
    case 'drawing':
      return drawingName(o);
    case 'alert':
      return t('alert.says', { name: indicatorName(o.indicatorId) });
    case 'order':
      return t('alert.orders', { name: indicatorName(o.indicatorId) });
    default: {
      const name = indicatorName(o.indicatorId);
      const title = o.plotTitle || `#${o.plot ?? 0}`;
      return title === name || title.startsWith(name) ? title : `${name}: ${title}`;
    }
  }
}

/** 'Crossing 7,123.45', 'RSI Greater Than 70', 'Moving Up 5% in 10 bars' */
export function conditionText(c: AlertCondition): string {
  if (c.left.type === 'event') return eventText(c.left.event);
  if (isCompany(c.left)) return companyText(c);
  const left = operandText(c.left, c.right?.type === 'price');
  if (c.op === 'fires') return left;
  const op = t(`alert.op.${c.op}`);
  const at = timeOf(c.right);
  if (at !== null) return `${op} ${timeText(at)}${c.right?.drawing ? ` (${drawingName(c.right)})` : ''}`;
  const plan = planOf(c.right);
  if (plan) return t('alert.text.plan', { op, entry: formatPrice(plan[0]), target: formatPrice(plan[1]), stop: formatPrice(plan[2]) });
  const right = operandText(c.right, true);
  const text = isMoving(c.op)
    ? t(c.bars === 1 ? 'alert.text.moving1' : 'alert.text.moving', { op, by: `${right}${c.op.endsWith('_pct') ? '%' : ''}`, n: c.bars ?? 10 })
    : c.right2
      ? t('alert.text.channel', { op, a: right, b: operandText(c.right2, true) })
      : `${op} ${right}`;
  return [left, text].filter(Boolean).join(' ') + (c.tf ? ` (${c.tf})` : '');
}

export const alertSummary = (a: Pick<AlertItem, 'conditions'>): string =>
  a.conditions.map(conditionText).join(t('alert.text.and'));

/** What the user called it, or what it does. */
export const alertName = (a: AlertItem): string => a.name || `${targetName(a)} ${alertSummary(a)}`;

export const triggerText = (a: Pick<AlertItem, 'trigger' | 'cooldownSec'>): string =>
  a.trigger === 'every' && a.cooldownSec ? t('alert.meta.every', { n: a.cooldownSec }) : t(`alert.trigger.${a.trigger}`);

/** '3 d 4 h', '12 min' — the two largest units */
export function span(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  const [d, hr, m] = [Math.floor(s / 86400), Math.floor((s % 86400) / 3600), Math.floor((s % 3600) / 60)];
  if (d > 0) return [t('alert.span.d', { n: d }), hr > 0 && d < 10 ? t('alert.span.h', { n: hr }) : ''].filter(Boolean).join(' ');
  if (hr > 0) return [t('alert.span.h', { n: hr }), m > 0 ? t('alert.span.m', { n: m }) : ''].filter(Boolean).join(' ');
  return m > 0 ? t('alert.span.m', { n: m }) : t('alert.span.s', { n: s });
}

export function expiryText(a: Pick<AlertItem, 'expiresAt' | 'status' | 'conditions'>, now: number): string {
  const at = momentOf(a);
  if (at !== null) return at > now ? t('alert.time.in', { span: span(at - now) }) : t('alert.time.over');
  if (!a.expiresAt) return t('alert.expires.never');
  if (a.expiresAt <= now) return t('alert.expires.gone', { time: formatLocal(a.expiresAt) });
  return t('alert.expires.in', { span: span(a.expiresAt - now) });
}

/** The price a price alert waits for that is nearest to `price`; null when it waits for something else. */
export function nearestLevel(a: AlertItem, price: number): number | null {
  const levels = a.conditions
    .filter((c) => c.left.type === 'price' && !isMoving(c.op))
    .flatMap((c) => [c.right, c.right2])
    .flatMap((o) => (o?.type === 'value' ? [o.value as number] : (planOf(o) ?? [])));
  return levels.reduce<number | null>((best, v) => (best === null || Math.abs(v - price) < Math.abs(best - price) ? v : best), null);
}

/** What its message need not say: which price of a position, and that it comes late. */
export const firedNote = (e: AlertLogEntry): string[] => [
  ...(e.parts?.length ? [e.parts.map((p) => t(`dr.pos.level.${p}`)).join(', ')] : []),
  ...(e.dueAt && e.firedAt - e.dueAt > 60 ? [t('alert.time.late', { time: formatLocal(e.dueAt), span: span(e.firedAt - e.dueAt) })] : []),
];

export const firedTitle = (e: AlertLogEntry): string => e.name || t('alert.fired', { symbol: subjectOf(e) });

export function deliveryText(w: AlertDelivery): string {
  if (w.status === 'ok') return t('alert.hook.ok', { code: w.code ?? 200 });
  if (w.status === 'pending') return t('alert.hook.pending');
  const why = w.error === 'http_status' ? `HTTP ${w.code}` : t(`alert.hook.${w.error ?? 'network'}`);
  return t('alert.hook.failed', { error: why });
}

/** Label of a chart line: which way it looks, and the alert's name if it has one. */
export function lineTitle(a: AlertItem, c: AlertCondition): string {
  const arrow = /up(_pct)?$|greater/.test(c.op) ? '↑' : /down(_pct)?$|less/.test(c.op) ? '↓' : isChannel(c.op) ? '⇕' : '↕';
  const left = c.left.type === 'price' ? '' : `${indicatorName(c.left.indicatorId)} `;
  const text = a.name || `${left}${t(`alert.op.${c.op}`)}`;
  return `${arrow} ${text.length > 26 ? `${text.slice(0, 25)}…` : text}`;
}

/** What the server takes for an alert that exists already. */
export const toInput = (a: AlertItem): AlertUpsertInput => ({
  name: a.name,
  symbol: a.symbol,
  watchlist: a.watchlist,
  tf: a.tf,
  session: a.session,
  adj: a.adj,
  conditions: a.conditions,
  trigger: a.trigger,
  cooldownSec: a.cooldownSec,
  expiresAt: a.expiresAt,
  message: a.message,
  notify: a.notify,
  enabled: a.enabled,
});
