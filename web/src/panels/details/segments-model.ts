import type { Segments, SegmentRow, SegmentView } from './api';
import { SEGMENT_AXES as AXES, type DetailSettings } from './settings';

export type Axis = DetailSettings['axis'];
export type Measure = DetailSettings['measure'];
/** Colours there are; parts beyond them share a grey. */
export const COLOURS = 7;

export const measureOf = (v: SegmentView): Measure => (v.measure === 'revenue' ? 'revenue' : 'profit');
/** A part keeps its colour when the company draws its borders anew: 'S:Cloud#2' is the one before that. */
export const baseOf = (id: string): string => id.replace(/#\d+$/, '');

export interface Choice {
  axis: Axis;
  measure: Measure;
  yearly: boolean;
}

export interface Chosen extends Choice {
  view: SegmentView;
  axes: Axis[];
  measures: Measure[];
  periods: boolean[];
}

/** The view that is asked for, or the nearest there is: a company may not divide its profit by region. */
export function chosenOf(views: readonly SegmentView[], want: Choice): Chosen | null {
  const axes = AXES.filter((a) => views.some((v) => v.axis === a));
  const axis = axes.find((a) => a === want.axis) ?? axes[0];
  const ofAxis = views.filter((v) => v.axis === axis);
  const measures = (['revenue', 'profit'] as const).filter((m) => ofAxis.some((v) => measureOf(v) === m));
  const measure = measures.find((m) => m === want.measure) ?? measures[0];
  const list = ofAxis.filter((v) => measureOf(v) === measure);
  const view = list.find((v) => (v.period === 'FY') === want.yearly) ?? list[0];
  if (!view) return null;
  return { axis, measure, view, axes, measures, yearly: view.period === 'FY', periods: [false, true].filter((y) => list.some((v) => (v.period === 'FY') === y)) };
}

/** A colour from 1 on for the parts of an axis that matter most, the same in all its views. */
export function coloursOf(views: readonly SegmentView[], axis: string): Map<string, number> {
  const most = new Map<string, number>();
  for (const v of views) {
    if (v.axis !== axis) continue;
    for (const r of v.rows) {
      if (r.kind === 'other') continue;
      const key = baseOf(r.id);
      let share = most.get(key) ?? 0;
      r.values.forEach((x, i) => {
        const total = Math.abs(v.total[i] ?? 0);
        // The parts of today before those of ten years ago
        if (x !== null && total > 0) share = Math.max(share, (Math.min(1, Math.abs(x) / total) * (i + 1)) / v.ends.length);
      });
      most.set(key, share);
    }
  }
  const seen = [...most.keys()];
  const chosen = new Set([...seen].sort((a, b) => (most.get(b) ?? 0) - (most.get(a) ?? 0)).slice(0, COLOURS));
  return new Map(seen.filter((k) => chosen.has(k)).map((k, i) => [k, i + 1]));
}

/** 0 for a part without a colour of its own, -1 for eliminations and the like */
export const colourOf = (r: SegmentRow, colours: ReadonlyMap<string, number>): number => (r.kind === 'other' ? -1 : (colours.get(baseOf(r.id)) ?? 0));

export interface Slice {
  colour: number;
  value: number;
  /** Several where they share the grey */
  rows: SegmentRow[];
  from: number;
  to: number;
}

/** What lies on top of what in a period: gains above zero, losses and eliminations below. */
export function stackOf(v: SegmentView, i: number, colours: ReadonlyMap<string, number>): Slice[] {
  const by = new Map<number, { value: number; rows: SegmentRow[] }[]>();
  for (const r of v.rows) {
    const x = r.values[i];
    if (x === null || x === 0) continue;
    const c = colourOf(r, colours);
    const list = by.get(c) ?? [];
    const same = c < 1 && list.find((s) => s.value > 0 === x > 0);
    if (same) {
      same.value += x;
      same.rows.push(r);
    } else list.push({ value: x, rows: [r] });
    by.set(c, list);
  }
  let [up, down] = [0, 0];
  return [...by.entries()]
    .sort(([a], [b]) => (a < 1 ? 100 - a : a) - (b < 1 ? 100 - b : b))
    .flatMap(([colour, list]) =>
      list.map(({ value, rows }) => {
        const from = value > 0 ? up : down;
        if (value > 0) up += value;
        else down += value;
        return { colour, value, rows, from, to: from + value };
      }),
    );
}

/** Percent of the whole company; null where that says nothing. */
export const shareAt = (v: SegmentView, value: number | null, i: number): number | null => {
  const total = v.total[i];
  return value === null || total === null || total <= 0 ? null : (100 * value) / total;
};

/** The change against the same period a year before, percent. */
export function changeAt(v: Pick<SegmentView, 'ends'>, values: ReadonlyArray<number | null>, i: number): number | null {
  const now = values[i];
  const day = Date.parse(v.ends[i]);
  const at = v.ends.findIndex((e) => Math.abs((day - Date.parse(e)) / 86_400_000 - 365) < 20);
  const was = at < 0 ? null : values[at];
  return now === null || was === null || was <= 0 ? null : 100 * (now / was - 1);
}

/** Where a row of an earlier make ends, the last period it has a figure of; -1 for a row of today. */
export function endedAt(r: SegmentRow, v: SegmentView): number {
  if (!v.rows.some((x) => x !== r && baseOf(x.id) === baseOf(r.id))) return -1;
  const last = r.values.reduce<number>((at, x, i) => (x === null ? at : i), -1);
  return v.rows.some((x) => x !== r && baseOf(x.id) === baseOf(r.id) && x.values.some((y, i) => y !== null && i > last)) ? last : -1;
}

/** The view for the panel: the newest period there is, and the kind of view that was chosen. */
export function newestOf(s: Segments, want: Pick<Choice, 'axis' | 'measure'>): Chosen | null {
  const both = [false, true].flatMap((yearly) => chosenOf(s.views, { ...want, yearly }) ?? []);
  return both.sort((a, b) => (b.view.ends.at(-1) ?? '').localeCompare(a.view.ends.at(-1) ?? ''))[0] ?? null;
}
