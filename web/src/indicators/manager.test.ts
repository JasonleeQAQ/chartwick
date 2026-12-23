import { expect, it } from 'vitest';
import type { ChartController } from '../chart/controller';
import { MAIN } from '../chart/panes';
import type { IndicatorInstance } from '../chart/state';
import { UndoStack } from '../core/undo';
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

class Kept extends Fake {
  now: IndicatorInstance[] = [{ key: 'ema', id: 'lib:ema', visible: true }];
  override list = (): IndicatorInstance[] => this.now;
  override apply = (l?: readonly IndicatorInstance[]): void => void (this.now = [...(l ?? [])]);
  constructor(readonly undo: UndoStack) {
    super();
    const panes = { ids: () => [MAIN], snapshot: () => ({}), restore: () => undefined, arrange: () => undefined };
    this.c = { panes, undo, changed: () => undefined } as unknown as ChartController;
  }
}

it('keeps all changes of a session in one step, until something else is done', () => {
  const undo = new UndoStack();
  const m = new Kept(undo);
  const put = m.session('ema');
  const length = (n: number): void => put({ ...m.now[0], inputs: { len: n } });
  const now = (): unknown => m.now[0].inputs?.len;
  for (const n of [10, 11, 12]) length(n);
  undo.undo();
  expect([now(), undo.canUndo]).toEqual([undefined, false]);
  undo.redo();
  expect(now()).toBe(12);
  undo.push({ label: 'a line', undo: () => undefined, redo: () => undefined });
  length(13);
  length(14);
  undo.undo();
  expect(now()).toBe(12);
  length(15);
  expect(undo.canRedo).toBe(false);
  undo.undo();
  expect(now(), 'a change after an undo is a step of its own').toBe(12);
});
