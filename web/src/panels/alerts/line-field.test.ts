import { describe, expect, it } from 'vitest';
import type { ChartController } from '../../chart/controller';
import { Emitter } from '../../core/events';
import type { AlertCondition, AlertDrawing } from '../../net/types';
import { asDrawnNow, drawingSource, extendRight, type DrawingLike } from './drawings';
import { LineFields } from './line-field';

const DAY = 86400;

/** A chart with one trend line that can be changed as another device would. */
function chart(log = false) {
  let line: DrawingLike | undefined = { id: 'd1', tool: 'trendline', pane: 'main', mod: 5, points: [{ t: DAY, p: 100 }, { t: 3 * DAY, p: 110 }], style: { extendR: false } };
  const events = new Emitter<{ changed: void }>();
  const plugin = {
    get: (id: string) => (id === line?.id ? line : undefined),
    docOf: () => 'doc',
    context: () => ({ log }),
    events,
    update: (_ids: string[], _label: string, fn: (d: DrawingLike) => DrawingLike) => put({ ...fn(line as DrawingLike), mod: (line?.mod ?? 0) + 1 }),
  };
  const put = (d: DrawingLike | undefined): void => {
    line = d;
    events.emit('changed', undefined);
  };
  return { c: { plugin: () => plugin } as unknown as ChartController, put, line: () => line as DrawingLike };
}

const waiting = (d: AlertDrawing): AlertCondition[] => [{ left: { type: 'price' }, op: 'crossing', right: { type: 'drawing', drawing: d } }];

function editor(at: ReturnType<typeof chart>, first: AlertDrawing, had: AlertCondition[] = [], now = 2 * DAY) {
  let list = waiting(first);
  let drawn = 0;
  const f = new LineFields({ chart: at.c, conditions: () => list, had, now: () => now, barNow: () => now, change: (l) => ((list = l), drawn++) });
  return { f, drawing: () => list[0].right?.drawing as AlertDrawing, drawn: () => drawn };
}

describe('the line an editor waits at', () => {
  const source = (at: ReturnType<typeof chart>, log = false): AlertDrawing => drawingSource(at.line(), 'doc', log) as AlertDrawing;

  it('is the one on the chart when that is moved while the editor is open', () => {
    const at = chart();
    const e = editor(at, { ...source(at), edge: 'upper' });
    at.put({ ...at.line(), mod: 6, points: [{ t: DAY, p: 90 }, { t: 3 * DAY, p: 95 }] });
    expect(e.drawing()).toMatchObject({ mod: 6, edge: 'upper', points: [{ p: 90 }, { p: 95 }] });
    expect(e.f.news).toBe('moved');
    at.put(undefined);
    expect(e.drawing().points[0].p).toBe(90);
    expect(e.f.news).toBe('gone');
    e.f.close();
    at.put({ ...at.line(), id: 'd1', tool: 'trendline', pane: 'main', mod: 8, points: [{ t: DAY, p: 1 }, { t: 3 * DAY, p: 2 }], style: {} });
    expect(e.drawing().points[0].p).toBe(90);
  });

  it('says nothing about another colour, nor about what is on another chart', () => {
    const at = chart();
    const e = editor(at, source(at));
    at.put({ ...at.line(), mod: 6, style: { color: 'red' } });
    expect(e.drawing().mod).toBe(6);
    expect(e.f.news).toBeNull();
    const other = editor(at, { ...source(at), id: 'elsewhere' });
    at.put({ ...at.line(), mod: 7 });
    expect(other.f.news).toBeNull();
  });

  it('is the newer one when an alert is opened whose copy is older, and never an older one', () => {
    const at = chart();
    const e = editor(at, { ...source(at), mod: 3, points: [{ t: DAY, p: 1 }, { t: 3 * DAY, p: 2 }] });
    e.f.follow(false);
    expect(e.drawing().points[0].p).toBe(100);
    expect(e.f.news).toBeNull();
    const ahead = { ...source(at), mod: 9, points: [{ t: DAY, p: 1 }, { t: 3 * DAY, p: 2 }] };
    expect(asDrawnNow(at.c, ahead)).toBe(ahead);
  });

  it('stays on the scale it was made on', () => {
    const at = chart(true);
    expect(source(at, true).logScale).toBe(true);
    expect(extendRight(at.c, { ...source(at), logScale: true })).toMatchObject({ extendRight: true, logScale: true });
    expect(extendRight(at.c, source(at))?.logScale).toBeUndefined();
    const e = editor(at, source(at));
    expect(e.f.logScale).toBe(false);
    e.f.logScale = true;
    expect(e.drawing().logScale).toBe(true);
    const linear = chart();
    expect(editor(linear, source(linear)).f.logScale).toBeNull();
  });

  it('is over only for alerts that did not have it already', () => {
    const at = chart();
    const now = 9 * DAY;
    expect(editor(at, source(at), [], now).f.over()).toHaveLength(1);
    expect(editor(at, source(at), waiting({ ...source(at), points: [{ t: DAY, p: 1 }, { t: 2 * DAY, p: 1 }] }), now).f.over()).toHaveLength(0);
  });
});
