import { expect, it } from 'vitest';
import { MAIN } from '../chart/panes';
import type { IndicatorInstance } from '../chart/state';
import { IndicatorEdits } from './manager-edits';
import { BARS } from './order';

class Fake extends IndicatorEdits {
  private readonly panes = new Map([['rsi', 'ind:rsi']]);
  list = (): IndicatorInstance[] => ['rsi', 'ema'].map((key) => ({ key, id: `lib:${key}`, visible: true }));
  title = (key: string): string => key;
  paneOf(key: string): string {
    return this.panes.get(key) ?? MAIN;
  }
  protected declaredScale = (): 'pane' => 'pane';
  protected names = (): Map<string, string> => new Map();
  apply = (): void => undefined;
}

it('knows what lies in each pane, from back to front', () => {
  const m = new Fake();
  expect(m.stack(MAIN)).toEqual([BARS, 'ema']);
  expect(m.stack('ind:rsi')).toEqual(['rsi']);
});
