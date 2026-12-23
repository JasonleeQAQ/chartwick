import { afterEach, describe, expect, it } from 'vitest';
import type { IndicatorInstance } from '../chart/state';
import { setLang } from '../core/i18n';
import type { IndicatorRunResult, InputSpec } from '../net/types';
import { shortName } from './names';
import { inputText } from './input-text';

const spec = (title: string, value: unknown, over: Partial<InputSpec> = {}): InputSpec => ({ id: title, index: 0, title, kind: 'int', default: value, ...over });
const inst = (over: Partial<IndicatorInstance> = {}): IndicatorInstance => ({ key: 'ind-1', id: 'lib:x', visible: true, ...over });
const none = (): undefined => undefined;

const EMA = [
  spec('Length', 9),
  spec('Source', 'close', { kind: 'source' }),
  spec('Offset', 0),
  spec('Smoothing type', 'None', { kind: 'string', group: 'Smoothing' }),
  spec('Smoothing length', 14, { group: 'Smoothing' }),
];

describe('what the legend says of the inputs', () => {
  it('is the numbers an average or a band is known by', () => {
    expect(inputText(inst(), EMA, none)).toBe('9');
    expect(inputText(inst({ inputs: { Length: 50 } }), EMA, none)).toBe('50');
    expect(inputText(inst(), [spec('Length', 20), spec('Basis MA type', 'SMA', { kind: 'string' }), spec('StdDev', 2, { kind: 'float' }), spec('Offset', 0)], none)).toBe('20 2');
  });

  it('is of the others what was changed', () => {
    expect(inputText(inst({ inputs: { Source: 'hl2', Offset: 3 } }), EMA, none)).toBe('9 hl2 3');
    expect(inputText(inst({ inputs: { 'Smoothing type': 'SMA', 'Smoothing length': 5 } }), EMA, none)).toBe('9 SMA 5');
    expect(inputText(inst({ inputs: { Offset: 0 } }), [spec('Offset', 2)], none)).toBe('0');
  });

  it('names the indicator it takes its values from, and another interval', () => {
    const fed = inst({ sources: { Source: { key: 'ind-2', plot: 0 } }, calcTf: '1D' });
    expect(inputText(fed, EMA, (k) => (k === 'ind-2' ? 'RSI' : undefined))).toBe('9 RSI 1D');
  });

  it('stops after five, and leaves out what no one reads', () => {
    expect(inputText(inst(), [1, 2, 3, 4, 5, 6, 7].map((n) => spec(`a${n}`, n)), none)).toBe('1 2 3 4 5 …');
    const quiet = [spec('a', 1, { quiet: true }), spec('b', 2, { inactive: true }), spec('Anchor', 17e8, { type: 'time' }), spec('On', true, { kind: 'bool' }), spec('c', 3)];
    expect(inputText(inst(), quiet, none)).toBe('3');
  });
});

describe('the short name', () => {
  afterEach(() => setLang('en'));
  const e = (short: string): Parameters<typeof shortName>[0] => ({ inst: inst(), name: 'Long name', result: { short, title: 'Long name' } as IndicatorRunResult });

  it('is that of the script', () => {
    expect(shortName(e('EMA'))).toBe('EMA');
    expect(shortName(e(''))).toBe('Long name');
  });

  it('is in Chinese an abbreviation or the Chinese name', () => {
    setLang('zh');
    expect(shortName(e('EMA'), { short: 'EMA', nameZh: '指数移动平均线' })).toBe('EMA');
    expect(shortName(e('Chaikin Osc'), { short: 'Chaikin Osc', nameZh: '佳庆摆动指标' })).toBe('佳庆摆动指标');
    expect(shortName(e('My script'))).toBe('My script');
  });
});
