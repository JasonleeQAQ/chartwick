import { t } from '../../core/i18n';
import { dateField } from '../../ui/date-field';
import type { OptionSpec, Values } from '../../ui/options';
import type { GeoCtx } from '../context';
import type { Anchor, Drawing } from '../model';
import type { ToolInputs } from '../registry';
import { styleOf } from '../registry';
import { daysOf, realised, volText } from '../volatility';
import { billsNow } from '../../features/options/bills';
import { dataOf, expiryAt, madeOf, partsOf, type OptionStyle, type OwnLeg } from './option-model';

const round = (v: number): number => Number(v.toPrecision(5));

/** The volatility: the realised one, by that name, or one that is typed */
export function volInputs(ctx: GeoCtx, at: number, bars: number, typed: number | undefined): { specs: OptionSpec[]; values: Values; note: string } {
  const past = realised(ctx, at, bars);
  return {
    specs: [
      {
        key: 'volFrom',
        label: 'dr.opt.vol',
        kind: 'select',
        choices: [
          { value: 'realised', label: past ? t('dr.vol.from.realisedNow', { v: volText(past.value), n: past.bars }) : t('dr.vol.from.realised') },
          { value: 'typed', label: 'dr.vol.from.typed' },
        ],
      },
      { key: 'vol', label: 'dr.vol.typedValue', kind: 'number', min: 0.1, max: 1000, step: 0.1, unit: '%', when: (v) => v.volFrom === 'typed' },
    ],
    values: { volFrom: typed === undefined ? 'realised' : 'typed', vol: typed ?? round((past?.value ?? 0.2) * 100) },
    note: t('dr.vol.note'),
  };
}
export const readVol = (v: Values): number | undefined => (v.volFrom === 'typed' ? Number(v.vol) : undefined);

/** A day as it is called at the exchange, whatever the zone of the browser */
const dateSpec = (key: string, today: string): OptionSpec => ({
  key,
  label: 'dr.opt.expiry',
  kind: 'custom',
  make: (value, emit) => {
    const f = dateField(String(value), { time: false, today });
    const tell = (): void => {
      const v = f.value();
      if (v) emit(v.slice(0, 10));
    };
    f.input.addEventListener('input', tell);
    // The calendar behind the button only writes into the field.
    f.el.addEventListener('change', tell);
    return { el: f.el, set: (v) => (f.input.value = String(v)) };
  },
});

interface LegValues {
  side: number;
  kind: OwnLeg['kind'];
  count: number;
  strike: number;
  expiry: string;
  typed: boolean;
  premium: number;
}

/** The interest: what the bills yield where that is known, or a typed one */
function rateInputs(d: Drawing, s: OptionStyle): { specs: OptionSpec[]; values: Values } {
  const bills = dataOf(d).bills ?? billsNow();
  const own = dataOf(d).bills === undefined;
  return {
    specs: [
      ...(bills ? [{ key: 'rateFrom', label: 'dr.opt.rate', kind: 'select', choices: [{ value: 'bills', label: t('dr.opt.rate.from.bills', { v: `${bills.value}%`, date: bills.day }) }, { value: 'typed', label: 'dr.vol.from.typed' }] } satisfies OptionSpec] : []),
      { key: 'rate', label: bills ? 'dr.opt.rate.typedValue' : 'dr.opt.rate', kind: 'number', min: 0, max: 100, step: 0.1, unit: '%', when: (v) => v.rateFrom === 'typed' },
    ],
    values: { rateFrom: own ? 'typed' : 'bills', rate: s.rate },
  };
}

export function optionInputs(d: Drawing, ctx: GeoCtx): ToolInputs {
  const s = styleOf<OptionStyle>(d);
  const rate = rateInputs(d, s);
  const { entry, ends, legs } = partsOf(d);
  const made = madeOf(d, ctx);
  const days = daysOf(ctx);
  const vol = volInputs(ctx, ctx.index(entry.t), s.volBars, typeof d.data?.vol === 'number' ? d.data.vol : undefined);
  const nextYear = days.dateOf(entry.t + 365 * 86_400);
  const specs: OptionSpec[] = [
    { key: 'entry', label: 'dr.opt.entry', kind: 'number', min: 1e-9, step: ctx.tick || undefined, group: 'dr.opt.position' },
    ...vol.specs,
    ...rate.specs,
    ...legs.flatMap((l, i): OptionSpec[] => {
      const k = `legs.l${i}`;
      const group = t('dr.opt.leg', { n: i + 1 });
      const asset = l.kind === 'asset';
      const typed = (v: Values): boolean => (v.legs as Record<string, LegValues>)[`l${i}`].typed;
      return [
        { key: `${k}.side`, label: 'dr.opt.side', kind: 'select', group, choices: [{ value: 1, label: 'dr.opt.buy' }, { value: -1, label: 'dr.opt.sell' }] },
        { key: `${k}.count`, label: 'dr.opt.count', kind: 'number', min: 0.001, max: 1e6, group },
        ...(asset
          ? []
          : ([
              { key: `${k}.kind`, label: 'dr.opt.kind', kind: 'select', group, choices: [{ value: 'call', label: 'dr.opt.call' }, { value: 'put', label: 'dr.opt.put' }] },
              { key: `${k}.strike`, label: 'dr.opt.strike', kind: 'number', min: 1e-9, group },
              { ...dateSpec(`${k}.expiry`, nextYear), group },
              { key: `${k}.typed`, label: 'dr.opt.premiumTyped', kind: 'bool', group },
              { key: `${k}.premium`, label: 'dr.opt.premium', kind: 'number', min: 0, inline: true, disabled: (v) => !typed(v), group },
            ] satisfies OptionSpec[])),
      ];
    }),
  ];
  const values: Values = {
    entry: entry.p,
    ...vol.values,
    ...rate.values,
    legs: Object.fromEntries(
      legs.map((l, i): [string, LegValues] => [
        `l${i}`,
        { side: l.side, kind: l.kind, count: l.count, strike: ends[i].p, expiry: days.dateOf(ends[i].t), typed: l.premium !== undefined, premium: l.premium ?? round(made?.legs[i].premium ?? 0) },
      ]),
    ),
  };
  return { specs, values, note: `${t('dr.opt.note')} ${vol.note}`, apply };
}

function apply(d: Drawing, was: Values, now: Values, ctx: GeoCtx): Partial<Drawing> {
  const { entry, ends, legs } = partsOf(d);
  const first: Anchor = now.entry === was.entry ? entry : { t: entry.t, p: Number(now.entry) };
  const [before, after] = [was, now].map((v) => v.legs as Record<string, LegValues>);
  const points = ends.map((e, i): Anchor => {
    const [a, b] = [before[`l${i}`], after[`l${i}`]];
    if (legs[i].kind === 'asset') return { ...first };
    const day = b.expiry === a.expiry ? null : daysOf(ctx).closingOn(b.expiry);
    return { t: day === null ? e.t : expiryAt(ctx, day, entry.t), p: b.strike === a.strike ? e.p : b.strike };
  });
  const vol = readVol(now);
  const bills = now.rateFrom === 'typed' ? undefined : (dataOf(d).bills ?? billsNow() ?? undefined);
  // Where the bills count nothing is typed, so that the next drawing takes them, too.
  const { rate: _, ...unrated } = d.style;
  return {
    points: [first, ...points],
    style: bills || now.rate === 0 ? unrated : { ...unrated, rate: now.rate },
    data: {
      ...d.data,
      vol,
      bills,
      legs: legs.map((l, i): OwnLeg => {
        const v = after[`l${i}`];
        return { kind: v.kind, side: v.side === -1 ? -1 : 1, count: v.count, ...(v.typed && l.kind !== 'asset' ? { premium: v.premium } : {}) };
      }),
    },
  };
}
