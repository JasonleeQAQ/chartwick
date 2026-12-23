import { describe, expect, it } from 'vitest';
import { dragStep, lineAt, mapWindow } from './map';

describe('the map of a script', () => {
  it('shows all lines when they fit, wherever the text stands', () => {
    expect(mapWindow(100, 300, 2, 0).first).toBe(1);
    expect(mapWindow(100, 300, 2, 1).first).toBe(1);
  });

  it('goes from the first lines to the last with the text', () => {
    expect(mapWindow(1000, 300, 2, 0)).toEqual({ first: 1, rows: 150 });
    expect(mapWindow(1000, 300, 2, 0.5).first).toBe(426);
    const end = mapWindow(1000, 300, 2, 1);
    expect(end.first + end.rows).toBe(1001);
    expect(mapWindow(1000, 300, 2, 7)).toEqual(end);
  });

  it('knows the line under the pointer', () => {
    const w = mapWindow(1000, 300, 2, 0.5);
    expect(lineAt(w, 0, 2, 1000)).toBe(426);
    expect(lineAt(w, 299, 2, 1000)).toBe(575);
    expect(lineAt(mapWindow(20, 300, 2, 0), 250, 2, 20)).toBe(20);
    expect(lineAt(mapWindow(20, 300, 2, 0), -5, 2, 20)).toBe(1);
  });

  it('takes the text to its end when the window is dragged to the end of the map', () => {
    // 1000 lines of 20 px in 300 px: the window is 15 lines, 30 px of the map.
    expect(dragStep(20_000 - 300, 1000, 300, 2, 30) * 270).toBeCloseTo(19_700);
    expect(dragStep(100, 20, 300, 2, 40)).toBe(0);
  });
});
