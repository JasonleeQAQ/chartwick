import { describe, expect, it } from 'vitest';
import type { SegmentRow, SegmentView, Segments } from './api';
import { baseOf, changeAt, chosenOf, COLOURS, colourOf, coloursOf, endedAt, newestOf, shareAt, stackOf } from './segments-model';

const row = (id: string, ...values: Array<number | null>): SegmentRow => ({ id, name: id, values });
const view = (o: Partial<SegmentView>): SegmentView => ({ axis: 'segment', measure: 'revenue', period: 'FY', ends: ['2024-12-31', '2025-12-31'], total: [100, 200], rows: [row('S:A', 60, 150), row('S:B', 40, 50)], from: [0, 0], ...o });

describe('segments of a company', () => {
  it('gives the view asked for, or the nearest there is', () => {
    const views = [view({}), view({ period: 'FQ' }), view({ measure: 'pretax' }), view({ axis: 'region' })];
    expect(chosenOf(views, { axis: 'segment', measure: 'profit', yearly: false })).toMatchObject({ measure: 'profit', yearly: true, axes: ['segment', 'region'], measures: ['revenue', 'profit'], periods: [true] });
    expect(chosenOf(views, { axis: 'product', measure: 'revenue', yearly: false })).toMatchObject({ axis: 'segment', yearly: false, periods: [false, true] });
    expect(chosenOf(views, { axis: 'region', measure: 'profit', yearly: false })).toMatchObject({ axis: 'region', measure: 'revenue', yearly: true });
    expect(chosenOf([], { axis: 'region', measure: 'profit', yearly: false })).toBeNull();
  });

  it('keeps the colour of a part in every view, and only the large ones have one', () => {
    const many = Array.from({ length: 10 }, (_, i) => row(`S:${i}`, i + 1, i + 1));
    const years = view({ total: [55, 55], rows: many });
    const quarters = view({ period: 'FQ', total: [55, 55], rows: [...many].reverse() });
    const a = coloursOf([years, quarters], 'segment');
    expect(a).toEqual(new Map(['S:3', 'S:4', 'S:5', 'S:6', 'S:7', 'S:8', 'S:9'].map((id, i) => [id, i + 1])));
    expect(a.size).toBe(COLOURS);
    expect(colourOf(row('S:9#2'), a)).toBe(7);
    expect(colourOf(row('S:0'), a)).toBe(0);
    expect(colourOf({ ...row('S:9'), kind: 'other' }, a)).toBe(-1);
    expect(coloursOf([years], 'region').size).toBe(0);
  });

  it('stacks gains upwards and losses downwards, the small ones together', () => {
    const v = view({ total: [90, 0], rows: [row('S:A', 60, 0), row('S:B', -10, 0), row('S:x', 20, 0), row('S:y', 30, null), { ...row('S:E', -10, 0), kind: 'other' }] });
    const got = stackOf(v, 0, new Map([['S:A', 1], ['S:B', 2]]));
    expect(got.map((s) => [s.colour, s.from, s.to, s.rows.length])).toEqual([[1, 0, 60, 1], [2, 0, -10, 1], [0, 60, 110, 2], [-1, -10, -20, 1]]);
    expect(got.reduce((n, s) => n + s.value, 0)).toBe(90);
    expect(stackOf(v, 1, new Map())).toEqual([]);
  });

  it('compares with the same period a year before, whatever day it ended', () => {
    const v = { ends: ['2024-09-28', '2024-12-28', '2025-09-27', '2025-12-27'] };
    expect(changeAt(v, [10, 20, 12, 10], 2)).toBeCloseTo(20);
    expect(changeAt(v, [10, 20, 12, 10], 3)).toBeCloseTo(-50);
    expect(changeAt(v, [10, 20, 12, 10], 1)).toBeNull();
    expect(changeAt(v, [-10, null, 12, 10], 2)).toBeNull();
    expect(changeAt(v, [10, null, 12, 10], 3)).toBeNull();
  });

  it('has no share of a loss', () => {
    const v = view({ total: [-5, 200] });
    expect([shareAt(v, 3, 0), shareAt(v, 50, 1), shareAt(v, null, 1)]).toEqual([null, 25, null]);
  });

  it('knows a row of before the company was divided anew', () => {
    const v = view({ rows: [row('S:A', null, 5), row('S:A#2', 4, null), row('S:B', 3, null)] });
    expect(v.rows.map((r) => endedAt(r, v))).toEqual([-1, 0, -1]);
    expect(baseOf('S:A#12')).toBe('S:A');
  });

  it('shows the newest period in the panel, whether a year or a quarter', () => {
    const s = (views: SegmentView[]): Segments => ({ currency: 'USD', left: 0, filings: [], source: 'SEC', views });
    expect(newestOf(s([view({}), view({ period: 'FQ', ends: ['2025-12-31', '2026-03-31'] })]), { axis: 'segment', measure: 'revenue' })?.view.period).toBe('FQ');
    expect(newestOf(s([view({}), view({ period: 'FQ', ends: ['2025-06-30', '2025-09-30'] })]), { axis: 'segment', measure: 'revenue' })?.view.period).toBe('FY');
    expect(newestOf(s([]), { axis: 'segment', measure: 'revenue' })).toBeNull();
  });
});
