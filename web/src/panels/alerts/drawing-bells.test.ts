import { describe, expect, it } from 'vitest';
import type { AlertDrawing, AlertItem } from '../../net/types';
import { bellAt, byDrawing } from './drawing-bells';

// Times and prices are pixels here; prices grow upwards.
const pane = { x: (t: number) => t, y: (p: number) => 400 - p, w: 800, h: 400 };
const at = (shape: AlertDrawing['shape'], points: Array<[number, number]>, more: Partial<AlertDrawing> = {}) => bellAt({ shape, points: points.map(([t, p]) => ({ t, p })), ...more }, pane);

describe('the bell of a drawing', () => {
  it('is on the line, towards its right end', () => {
    expect(at('line', [[100, 100], [600, 200]])).toEqual({ x: 500, y: 220 });
    expect(at('line', [[600, 200], [100, 100]])).toEqual({ x: 500, y: 220 });
    // The part that is seen counts, not the points.
    const far = at('line', [[-2000, 100], [-1000, 100]], { extendRight: true });
    expect(far?.y).toBe(300);
    expect(far && far.x > 400 && far.x < 800).toBe(true);
  });
  it('is nowhere when the line is out of sight', () => {
    expect(at('line', [[-300, 100], [-100, 100]])).toBeNull();
    expect(at('level', [[100, 900]], { extendLeft: true, extendRight: true })).toBeNull();
    expect(at('time', [[900, 0]])).toBeNull();
  });
  it('is on the side of a channel or a box that the alert watches', () => {
    const channel: Array<[number, number]> = [[100, 100], [600, 100], [100, 200]];
    expect(at('channel', channel, { edge: 'upper' })?.y).toBe(200);
    expect(at('channel', channel, { edge: 'lower' })?.y).toBe(300);
    expect(at('channel', channel, { edge: 'middle' })?.y).toBe(250);
    expect(at('box', [[100, 100], [600, 200]], { edge: 'lower' })?.y).toBe(300);
    expect(at('box', [[100, 100], [600, 200]])?.y).toBe(200);
  });
  it('is on the level of a retracement', () => {
    expect(at('levels', [[100, 100], [600, 200]], { level: 0.25 })?.y).toBe(400 - 175);
    expect(at('levels', [[100, 100], [600, 200]], { level: 0.25, reverse: true })?.y).toBe(400 - 125);
    expect(at('levels', [[100, 100], [600, 400]], { level: 0.5, logLevels: true, logScale: true })?.y).toBe(400 - 200);
  });
  it('is where a VWAP begins', () => {
    expect(at('vwap', [[100, 100]])).toEqual({ x: 100, y: 300 });
    expect(at('vwap', [[-1, 100]])).toBeNull();
  });
});

it('gathers the alerts of each drawing on this chart', () => {
  const alert = (id: string, drawing: string, p: Partial<AlertItem> = {}): AlertItem =>
    ({ id, symbol: 'US:SPY', status: 'active', enabled: true, conditions: [{ left: { type: 'price' }, op: 'crossing', right: { type: 'drawing', drawing: { id: drawing, points: [] } } }], ...p }) as AlertItem;
  const got = byDrawing([alert('a', 'x'), alert('b', 'x'), alert('c', 'y', { symbol: 'US:QQQ' }), alert('d', 'z', { enabled: false, status: 'triggered' }), alert('e', 'z', { enabled: false, status: 'paused' })], 'US:SPY', false);
  expect([...got].map(([id, l]) => `${id}:${l.map((a) => a.id).join('')}`)).toEqual(['x:ab', 'z:e']);
});
