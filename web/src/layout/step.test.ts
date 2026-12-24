import { expect, it } from 'vitest';
import { switchAll, type Next } from './step';

const chart = (symbol: string, tf: string) => ({
  symbol,
  tf,
  asked: 0,
  async switchTo(n: Next) {
    this.asked++;
    this.symbol = n.symbol ?? this.symbol;
    this.tf = n.tf ?? this.tf;
  },
});
const shown = (l: Array<{ symbol: string; tf: string }>): string[] => l.map((c) => `${c.symbol} ${c.tf}`);

it('goes back and forth', () => {
  const l = [chart('A', '1h'), chart('B', '1D')];
  const step = switchAll(l, { symbol: 'A' });
  expect(shown(l)).toEqual(['A 1h', 'A 1D']);
  step?.undo();
  expect(shown(l)).toEqual(['A 1h', 'B 1D']);
  step?.redo();
  expect(shown(l)).toEqual(['A 1h', 'A 1D']);
});

it('is no step when nothing changed', () => {
  expect(switchAll([chart('A', '1h')], { tf: '1h' })).toBeNull();
});

it('leaves alone what the step never changed', () => {
  const l = [chart('A', '1h'), chart('B', '1D')];
  const step = switchAll(l, { tf: '1h' });
  l[1].symbol = 'C'; // chosen on another device
  l[0].asked = 0;
  step?.undo();
  expect(shown(l)).toEqual(['A 1h', 'C 1D']);
  expect(l[0].asked).toBe(0);
  step?.redo();
  expect(shown(l)).toEqual(['A 1h', 'C 1h']);
});

it('leaves alone what was changed again since', () => {
  const l = [chart('A', '1h'), chart('B', '1D'), chart('C', '1W')];
  const step = switchAll(l, { symbol: 'A', tf: '1h' });
  l[1].tf = '4h';
  l[2].symbol = 'D';
  step?.undo();
  expect(shown(l)).toEqual(['A 1h', 'B 4h', 'D 1W']);
});
