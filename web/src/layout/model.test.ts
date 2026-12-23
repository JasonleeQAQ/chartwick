import { describe, expect, it } from 'vitest';
import '../chart/types';
import { arrangement, ARRANGEMENTS, cellCount, inLine, layOut, moveDivider, partSizes } from './arrangements';
import { chartOfHash, layoutOfHash, MOST_CELLS, normalizeLayout, sharedPart, storedLayout } from './model';

describe('arrangements', () => {
  it('go from one to sixteen cells, with ids of their own, and fill the area without overlap', () => {
    expect(new Set(ARRANGEMENTS.map((a) => a.id)).size).toBe(ARRANGEMENTS.length);
    expect(Math.max(...ARRANGEMENTS.map((a) => cellCount(a.tree)))).toBe(MOST_CELLS);
    for (const a of ARRANGEMENTS) {
      const { cells } = layOut(a.tree);
      expect(cells, a.id).toHaveLength(cellCount(a.tree));
      expect(cells.reduce((s, c) => s + c.w * c.h, 0), a.id).toBeCloseTo(1, 6);
      for (const c of cells) expect(c.x >= -1e-9 && c.y >= -1e-9 && c.x + c.w <= 1 + 1e-9 && c.y + c.h <= 1 + 1e-9, a.id).toBe(true);
    }
  });

  it('a moved splitter gives one neighbour what the other loses, and stops before nothing is left', () => {
    const two = ARRANGEMENTS.find((a) => cellCount(a.tree) === 2);
    if (!two) throw new Error('no arrangement of two');
    const [d] = layOut(two.tree).dividers;
    const moved = layOut(two.tree, moveDivider(two.tree, undefined, d, 0.2)).cells;
    expect(moved[0].w * moved[0].h).toBeCloseTo(0.7, 6);
    expect(moved[1].w * moved[1].h).toBeCloseTo(0.3, 6);
    const far = layOut(two.tree, moveDivider(two.tree, undefined, d, 5)).cells;
    expect(far[1].w * far[1].h).toBeGreaterThan(0.02);
  });

  it('finds the dividers that continue a line, and only while they do', () => {
    const { tree } = arrangement('4');
    const { dividers } = layOut(tree);
    const pair = dividers.map((d, i) => ({ d, i })).filter(({ i }) => inLine(dividers, i).length === 2);
    expect(pair).toHaveLength(2);
    const [first] = pair;
    const bent = layOut(tree, moveDivider(tree, undefined, first.d, 0.1)).dividers;
    expect(inLine(bent, first.i)).toHaveLength(1);
  });

  it('ignores sizes that do not fit the arrangement', () => {
    expect(partSizes({ '': [1, 2, 3] }, '', 2)).toEqual(partSizes(undefined, '', 2));
  });
});

describe('stored layouts', () => {
  it('makes something usable of anything', () => {
    for (const raw of [null, 5, 'x', [], {}, { charts: 'no' }, { charts: [null, 7] }]) {
      const l = normalizeLayout(raw, 'Mine');
      expect(l.name).toBe('Mine');
      expect(l.charts.length).toBeGreaterThan(0);
      expect(l.charts[0].symbol).toBeTruthy();
    }
  });

  it('keeps ids, repairs doubles and fills the grid up', () => {
    const four = ARRANGEMENTS.find((a) => cellCount(a.tree) === 4);
    const l = normalizeLayout({ name: 'L', grid: four?.id, active: 9, charts: [{ id: 'a', symbol: 'US:AAPL', tf: '60', type: 'line' }, { id: 'a' }, { id: 'c1' }] });
    expect(l.charts.map((c) => c.id)).toEqual(['a', 'c2', 'c1', 'c3']);
    expect(l.charts[0]).toMatchObject({ symbol: 'US:AAPL', tf: '1h', type: 'line' });
    expect(l.charts[3].symbol).toBe('US:AAPL');
    expect(l.active).toBe(0);
  });

  it('gives indicators keys and drops what has no id', () => {
    const [c] = normalizeLayout({ charts: [{ indicators: [{ id: 'lib:ema', inputs: { len: 9 } }, { id: 'lib:ema', key: 'x' }, { id: 'lib:rsi', key: 'x', visible: false }, { key: 'y' }, 3] }] }).charts;
    expect(c.indicators.map((i) => [i.id, i.visible])).toEqual([['lib:ema', true], ['lib:ema', true], ['lib:rsi', false]]);
    expect(new Set(c.indicators.map((i) => i.key)).size).toBe(3);
    expect(c.indicators[0].inputs).toEqual({ len: 9 });
  });

  it('keeps the colour of a group it knows', () => {
    expect(normalizeLayout({ charts: [{ group: 'blue' }] }).charts[0].group).toBe('blue');
    for (const group of ['toString', 'beige', 4]) expect('group' in normalizeLayout({ charts: [{ group }] }).charts[0]).toBe(false);
  });

  it('keeps fields of a newer version', () => {
    expect(normalizeLayout({ future: 1, charts: [{ later: 2 }] })).toMatchObject({ future: 1, charts: [{ later: 2 }] });
  });

  it('makes no more charts than a grid can show, and keeps the rest as one thing', () => {
    const charts = Array.from({ length: 200_000 }, (_, i) => ({ symbol: `S${i}` }));
    const l = normalizeLayout({ charts });
    expect(l.charts).toHaveLength(MOST_CELLS);
    expect(l.unread).toEqual([charts.slice(MOST_CELLS)]);
    expect(storedLayout(normalizeLayout(storedLayout(l))).unread).toEqual(l.unread);
  });

  it('does not count scrolling as a change of the layout', () => {
    const a = normalizeLayout({ charts: [{ id: 'a', range: { from: 1, to: 2 }, barSpacing: 5 }] });
    const b = normalizeLayout({ active: 0, charts: [{ id: 'a', range: { from: 5, to: 9 }, barSpacing: 9 }] });
    expect(sharedPart(a)).toEqual(sharedPart(b));
  });
});

describe('a link to a layout', () => {
  it('is read, and a broken one does not stop the page', () => {
    expect(layoutOfHash('#layout=a%20b')).toBe('a b');
    expect(layoutOfHash('#layout=%')).toBe('');
    expect(layoutOfHash('#other')).toBeNull();
  });
});

describe('a link to one chart', () => {
  it('names the symbol and, if it is one, the interval', () => {
    expect(chartOfHash(`#${new URLSearchParams({ symbol: 'US:SPY/QQQ*2', tf: '4h' })}`)).toEqual({ symbol: 'US:SPY/QQQ*2', tf: '4h' });
    expect(chartOfHash('#symbol=US:SPY&tf=nonsense')).toEqual({ symbol: 'US:SPY', tf: undefined });
    for (const h of ['', '#layout=x', '#symbol=', '#symbol=%20']) expect(chartOfHash(h)).toBeNull();
  });
});
