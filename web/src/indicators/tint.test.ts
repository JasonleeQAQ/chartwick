import { describe, expect, it } from 'vitest';
import type { FillResult, IndicatorRunResult, PlotResult } from '../net/types';
import { styled, type IndicatorStyles } from './styles';
import { apart } from './tint';

const res = (colors: string[], fills: FillResult[] = [], over: Partial<PlotResult> = {}): IndicatorRunResult =>
  ({ plots: colors.map((color, index) => ({ index, title: `p${index}`, style: 'line', width: 1, color, values: [1], ...over })), fills }) as unknown as IndicatorRunResult;
const BLUE = '#2962ff';
const EMA = res([BLUE]);
const shown = (r: IndicatorRunResult, s: IndicatorStyles | undefined): Array<string | undefined> => styled(r, s).plots.map((p) => p.color);

describe('one more of a kind', () => {
  it('gets the first free colour', () => {
    const second = apart(EMA, undefined, [EMA], []);
    expect(shown(EMA, second)).toEqual(['#ff9800']);
    const third = apart(EMA, undefined, [EMA, styled(EMA, second)], [res(['#E91E63'])]);
    expect(shown(EMA, third), 'nor that of another kind beside it').toEqual(['#00bcd4']);
  });

  it('keeps its own where nothing of its kind has it', () => {
    const red: IndicatorStyles = { items: { 'plot:0': { colors: { [BLUE]: '#f23645' }, width: 3 } } };
    expect(apart(EMA, undefined, [], [res([BLUE])], true), 'a script of somebody').toBeUndefined();
    expect(apart(EMA, red, [EMA], [])).toBe(red);
    const copy = apart(EMA, red, [EMA, styled(EMA, red)], []);
    expect([shown(EMA, copy), copy?.items?.['plot:0'].width], 'a copy of one that was painted').toEqual([['#ff9800'], 3]);
  });

  it('of another kind changes a single line only, and only what the script chose', () => {
    expect(shown(EMA, apart(EMA, undefined, [], [res(['#ff6d00', BLUE, BLUE])]))).toEqual(['#ff9800']);
    expect(apart(EMA, undefined, [], [res([BLUE], [], { values: [null] })]), 'beside a line that is switched off').toBeUndefined();
    expect(apart(res(['#ff6d00', BLUE, BLUE]), undefined, [], [EMA]), 'bands').toBeUndefined();
    const mine: IndicatorStyles = { items: { 'plot:0': { colors: { [BLUE]: '#f23645' } } } };
    expect(apart(EMA, mine, [], [res(['#f23645'])]), 'a colour that was chosen').toBe(mine);
  });

  it('changes the middle of bands beside a line of its colour, and leaves colours that belong together', () => {
    const vwap = res([BLUE, '#43a047', '#43a047']);
    const beside = apart(vwap, undefined, [], [EMA]);
    expect(shown(vwap, beside)).toEqual(['#ff9800', '#43a047', '#43a047']);
    expect(new Set([...shown(vwap, apart(vwap, undefined, [vwap], [vwap])), BLUE, '#43a047']).size, 'a second one: line and bands').toBe(4);
    expect(apart(res([BLUE, '#e91e63', '#4caf50']), undefined, [], [EMA]), 'three lines of a kind of their own').toBeUndefined();
  });

  it('changes the bands and the area between them, not the line in the middle', () => {
    const bb = res(['#ff6d00', BLUE, BLUE], [{ index: 0, a: 1, b: 2, color: 'rgba(41, 98, 255, 0.05)' }]);
    const s = apart(bb, undefined, [bb], []);
    expect(shown(bb, s)).toEqual(['#ff6d00', '#ff9800', '#ff9800']);
    expect(styled(bb, s).fills?.[0].color).toBe('rgba(255, 152, 0, 0.05)');
  });

  it('leaves alone what says something with its colours', () => {
    const trend = res([BLUE], [], { colors: ['#0f0', '#f00'] });
    expect(apart(trend, undefined, [trend], [])).toBeUndefined();
  });

  it('finds one also when all are taken', () => {
    const all = Array.from({ length: 12 }).reduce<IndicatorRunResult[]>((l) => [...l, styled(EMA, apart(EMA, undefined, l, []))], []);
    expect(new Set(all.map((r) => r.plots[0].color)).size).toBe(11);
  });
});
