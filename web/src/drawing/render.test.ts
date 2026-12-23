import { describe, expect, it } from 'vitest';
import { drawHandles, drawShapes, type Surface } from './render';
import { ellipsePts } from './geometry';
import { line, poly, rect, text, type Shape } from './shapes';

type Call = [name: string, ...args: unknown[]];

/** A canvas that writes down what is done to it. */
function surface(ratio = 1): { g: Surface; calls: Call[]; of(name: string): unknown[][] } {
  const calls: Call[] = [];
  const state: Record<string, unknown> = {};
  const ctx = new Proxy(state, {
    get: (_t, k: string) => (k in state ? state[k] : (...args: unknown[]) => void calls.push([k, ...args])),
    set: (_t, k: string, v) => {
      state[k] = v;
      calls.push([`=${k}`, v]);
      return true;
    },
  }) as unknown as CanvasRenderingContext2D;
  return {
    g: { ctx, w: 400, h: 200, hpr: ratio, vpr: ratio, measure: (s) => s.length * 7 },
    calls,
    of: (name) => calls.filter((c) => c[0] === name).map((c) => c.slice(1)),
  };
}
const draw = (s: Shape, ratio = 1): ReturnType<typeof surface> => {
  const x = surface(ratio);
  drawShapes(x.g, [s]);
  return x;
};
const stroke = (width: number, more = {}): { color: string; width: number } => ({ color: '#123456', width, ...more });

describe('renderer', () => {
  it('puts level and upright lines on the pixel grid', () => {
    for (const ratio of [1, 1.25, 1.5, 2, 3]) {
      for (const width of [1, 2, 3, 4]) {
        const flat = draw(line({ x: 10, y: 50.3 }, { x: 300, y: 50.3 }, stroke(width, { dash: 'dashed' })), ratio);
        const [, y] = flat.of('moveTo')[0] as number[];
        const w = flat.of('=lineWidth')[0][0] as number;
        expect(Number.isInteger(w)).toBe(true);
        // Both edges of the stroke are whole device pixels.
        expect(Number.isInteger(y - w / 2)).toBe(true);
        expect(flat.of('lineTo')[0][1]).toBe(y);
        const up = draw(line({ x: 70.7, y: 5 }, { x: 70.7, y: 150 }, stroke(width, { dash: 'dashed' })), ratio);
        const left = (up.of('moveTo')[0] as number[])[0] - w / 2;
        expect(Number.isInteger(left)).toBe(true);
        // A solid one is filled, in the same place.
        expect(draw(line({ x: 10, y: 50.3 }, { x: 300, y: 50.3 }, stroke(width)), ratio).of('fillRect')).toEqual([[10 * ratio, y - w / 2, 290 * ratio, w]]);
        expect(draw(line({ x: 70.7, y: 5 }, { x: 70.7, y: 150 }, stroke(width)), ratio).of('fillRect')).toEqual([[left, 5 * ratio, w, 145 * ratio]]);
      }
    }
  });

  it('scales dashes with the screen and leaves solid lines without any', () => {
    const at = (dash: string, ratio: number): unknown => draw(line({ x: 0, y: 0 }, { x: 50, y: 60 }, stroke(2, { dash })), ratio).of('setLineDash')[0][0];
    expect(at('solid', 1)).toEqual([]);
    expect(at('dashed', 2)).toEqual((at('dashed', 1) as number[]).map((v) => v * 2));
    expect(at('dotted', 2)).toEqual((at('dotted', 1) as number[]).map((v) => v * 2));
  });

  it('stays inside the pane when a line goes on for ever', () => {
    const { of } = draw(line({ x: 10, y: 100 }, { x: 20, y: 101 }, stroke(1), { extA: true, extB: true }));
    for (const [x, y] of [of('moveTo')[0], of('lineTo')[0]] as number[][]) {
      expect(x).toBeGreaterThan(-60);
      expect(x).toBeLessThan(460);
      expect(Math.abs(y)).toBeLessThan(260);
    }
    expect(draw(line({ x: -500, y: 10 }, { x: -300, y: 40 }, stroke(1))).of('stroke')).toHaveLength(0);
  });

  it('draws an arrow head at its end only, with the line stopping short of the tip', () => {
    const { of } = draw(line({ x: 10, y: 10 }, { x: 110, y: 10 }, stroke(2), { capB: 'arrow' }));
    expect(of('fill')).toHaveLength(1);
    const end = (of('lineTo')[0] as number[])[0];
    expect(end).toBeLessThan(110);
    expect((of('lineTo')[1] as number[])[0]).toBeCloseTo(110);
    // The end is off screen: no head at the edge of the pane.
    expect(draw(line({ x: 10, y: 10 }, { x: 900, y: 10 }, stroke(2), { capB: 'arrow' })).of('fill')).toHaveLength(0);
  });

  it('lets level bands share an edge without a seam', () => {
    const edge = (a: number, b: number): number[] => (draw(rect({ x: 0, y: a }, { x: 100, y: b }, { fill: '#112233' }), 1.5).of('fillRect') as number[][]).flatMap(([, y, , h]) => [y, y + h]);
    expect(Math.max(...edge(10, 33.3))).toBe(Math.min(...edge(33.3, 60)));
  });

  it('draws a small ellipse as one, a huge one by its points inside the pane', () => {
    const round = (r: number, x = 100): ReturnType<typeof surface> => {
      const o = { c: { x, y: 100 }, rx: r, ry: r / 2, rot: 0.3 };
      return draw(poly(ellipsePts(o.c, o.rx, o.ry, o.rot), { closed: true, fill: '#fff', stroke: stroke(2), oval: o }), 2);
    };
    expect(round(40).of('ellipse')).toEqual([[200, 200, 80, 40, 0.3, 0, 2 * Math.PI]]);
    expect(round(40).of('lineTo')).toHaveLength(0);
    expect(round(4000).of('ellipse')).toHaveLength(0);
    expect(round(4000).of('lineTo').length).toBeGreaterThan(8);
    expect(round(40, 5000).of('stroke')).toHaveLength(0);
  });

  it('fills huge shapes only where they are seen', () => {
    const pts = draw(poly([{ x: -1e6, y: -1e6 }, { x: 1e6, y: 0 }, { x: 0, y: 1e6 }], { fill: '#fff', closed: true })).of('lineTo') as number[][];
    expect(pts.length).toBeGreaterThan(2);
    for (const [x, y] of pts) expect(Math.max(Math.abs(x), Math.abs(y))).toBeLessThan(1000);
  });

  it('writes every line of a text and skips one that is off screen', () => {
    const { of } = draw(text(50, 50, 'one\ntwo\nthree', 12, '#000', { bg: '#fff', border: '#111' }));
    expect(of('fillText').map((c) => c[0])).toEqual(['one', 'two', 'three']);
    expect(of('roundRect')).toHaveLength(1);
    expect(draw(text(5000, 50, 'far', 12, '#000')).of('fillText')).toHaveLength(0);
  });

  it('puts the canvas back when a shape throws, for what is painted next', () => {
    const x = surface();
    const boom = (): never => {
      throw new Error('no');
    };
    const shapes = [
      { k: 'area', a: { x: 0, y: 0 }, b: { x: 50, y: 50 }, paint: (g: Surface) => (g.ctx.translate(5, 5), boom()) },
      { k: 'glyph', x: 50, y: 50, size: 20, box: 24, angle: 1, get paths(): string[] { return boom(); } },
      { ...text(50, 50, 'turned', 12, '#000', { angle: 1 }), get color(): string { return boom(); } },
    ] as unknown as Shape[];
    for (const s of shapes) expect(() => drawShapes(x.g, [s])).toThrow('no');
    expect(x.of('translate').length).toBeGreaterThan(3);
    expect([x.of('save').length, x.of('restore').length]).toEqual([3, 3]);
  });

  it('draws one ring per grip', () => {
    const x = surface(2);
    drawHandles(x.g, [{ x: 10, y: 10 }, { x: 50, y: 20 }], { bg: '#000', color: '#2962ff', size: 5 });
    expect(x.of('stroke').length).toBe(2);
  });
});
