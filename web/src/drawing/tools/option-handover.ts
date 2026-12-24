import { commands } from '../../core/commands';
import { shortSymbol } from '../../core/format';
import { t } from '../../core/i18n';
import { look, type Draft } from '../../features/options/state';
import { MOST_LEGS, type Leg } from '../../features/options/model';
import { toast } from '../../ui/toast';
import type { GeoCtx } from '../context';
import type { DrawingManager } from '../manager';
import type { Anchor, Drawing } from '../model';
import '../option-messages';
import { styleOf } from '../registry';
import { daysOf } from '../volatility';
import { dataOf, expiryAt, madeOf, partsOf, type OptionStyle, type OwnLeg } from './option-model';

const percentOf = (v: number): number => Number((v * 100).toFixed(2));

/** Its legs for the page of the options, with the volatility and the interest the drawing reckons with */
export function draftOf(d: Drawing, ctx: GeoCtx, symbol: string): Draft {
  const s = styleOf<OptionStyle>(d);
  const { entry, ends, legs } = partsOf(d);
  const m = madeOf(d, ctx);
  const own = dataOf(d);
  return {
    symbol,
    legs: legs.map((l, i): Leg =>
      l.kind === 'asset'
        ? { kind: 'asset', side: l.side, count: l.count, strike: 0, expiry: '', premium: l.premium ?? entry.p, from: 'typed' }
        : { kind: l.kind, side: l.side, count: l.count, strike: ends[i].p, expiry: daysOf(ctx).dateOf(ends[i].t), premium: l.premium ?? 0, from: l.premium === undefined ? 'estimate' : 'typed' },
    ),
    size: s.size,
    vol: m?.vol ? percentOf(m.vol.value) : null,
    // The page has the same bills, of today.
    rate: own.bills || s.rate === 0 ? null : s.rate,
    paid: s.paid,
  };
}

/** What a draft of the page changes in a drawing that begins at `entry`; null when nothing of it can be drawn. */
export function drawnOf(p: Draft, entry: Anchor, ctx: GeoCtx, was?: Drawing): Pick<Drawing, 'points' | 'data' | 'style'> | null {
  const legs = p.legs.slice(0, MOST_LEGS);
  const ends = legs.map((l): Anchor | null => {
    if (l.kind === 'asset') return { ...entry };
    const end = daysOf(ctx).closingOn(l.expiry);
    return end === null || end <= entry.t ? null : { t: expiryAt(ctx, end, entry.t), p: l.strike };
  });
  if (!legs.some((l) => l.kind !== 'asset') || ends.some((e) => e === null)) return null;
  const { rate: _r, paid: _p, size: _s, ...style } = was?.style ?? {};
  const { vol: _v, bills, ...data } = was?.data ?? {};
  // As it was handed over: then it stays what the bars tell.
  const same = was && dataOf(was).vol === undefined && p.vol === draftOf(was, ctx, p.symbol).vol;
  return {
    points: [entry, ...(ends as Anchor[])],
    style: { ...style, ...(p.rate ? { rate: p.rate } : {}), ...(p.paid ? { paid: p.paid } : {}), ...(p.size ? { size: p.size } : {}) },
    data: {
      ...data,
      ...(p.rate === null && bills !== undefined ? { bills } : {}),
      ...(p.vol === null || same ? {} : { vol: p.vol }),
      legs: legs.map((l): OwnLeg => ({ kind: l.kind, side: l.side, count: l.count, ...(l.from === 'estimate' || l.kind === 'asset' ? {} : { premium: l.premium }) })),
    },
  };
}

/** The drawing the page's legs came from: what is changed there goes back into it. */
let origin: { id: string; symbol: string } | null = null;

/** What somebody chose of the legs; a premium that is only an estimate is made anew every time. */
const chosen = (legs: readonly Leg[]): string => JSON.stringify(legs.map((l) => [l.kind, l.side, l.count, l.strike, l.expiry, l.from === 'estimate' ? null : l.premium]));

export function toPayoff(m: DrawingManager, d: Drawing): void {
  const ctx = m.context(d.pane);
  if (!ctx) return;
  const was = { draft: look.get().draft, origin };
  const draft = draftOf(d, ctx, m.c.symbol);
  origin = { id: d.id, symbol: m.c.symbol };
  look.set({ view: 'payoff', draft });
  commands.run('markets.view', { tab: 'options' });
  // The page keeps one position: what stood there is nowhere else.
  if (was.draft.legs.length === 0 || (was.draft.symbol === draft.symbol && chosen(was.draft.legs) === chosen(draft.legs))) return;
  const undo = (): void => {
    ({ origin } = was);
    look.set({ draft: was.draft });
  };
  toast({ title: t('dr.opt.replaced', { symbol: shortSymbol(was.draft.symbol) }), timeout: 10_000, action: { label: t('cmd.undo'), run: undo } });
}

/** Puts the page's legs on the chart of their symbol; false when no leg has an expiry ahead. */
export function fromPayoff(m: DrawingManager, p: Draft, bills: { value: number; day: string } | null): boolean {
  const ctx = m.context();
  const last = m.c.data.last;
  if (!ctx || !last) return false;
  const old = origin?.symbol === m.c.symbol ? m.get(origin.id) : undefined;
  if (old && !old.locked) {
    const next = drawnOf(p, old.points[0], ctx, old);
    if (!next) return false;
    m.update([old.id], 'dr.do.settings', (d) => ({ ...d, ...next }));
    m.select([old.id]);
    return true;
  }
  const entry = { t: last.time, p: last.close };
  const next = drawnOf(p, entry, ctx);
  if (!next) return false;
  const blank = m.blank('option', 'main');
  const { rate: _r, paid: _p, size: _s, ...look0 } = blank.style;
  const d: Drawing = { ...blank, ...next, style: { ...look0, ...next.style }, data: { ...(p.rate === null && bills ? { bills } : {}), ...next.data } };
  m.add([d]);
  m.select([d.id]);
  origin = { id: d.id, symbol: m.c.symbol };
  return true;
}
