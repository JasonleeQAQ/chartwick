// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { axisChoices, pinValue, readPin } from './axes/menu';
import type { ChartController } from './controller';
import { ScaleControl, type ScaleUser } from './scales';
import type { ChartCellState } from './state';
import type { AnySeries } from './types/registry';

const series = (price: number): AnySeries => ({ coordinateToPrice: (y: number) => price - y }) as unknown as AnySeries;

function setUp(side: 'left' | 'right' = 'right') {
  const chart = {
    panes: { has: (id: string) => id !== 'gone', index: () => 0, ids: () => ['main'], events: { on: vi.fn() } },
    settings: { get: () => ({ scales: { side }, canvas: {} }) },
    events: { on: vi.fn(), emit: vi.fn() },
    gone: true,
    lwc: { applyOptions: vi.fn(), priceScale: () => ({ applyOptions: vi.fn(), options: () => ({}) }) },
  };
  const scales = new ScaleControl(chart as unknown as ChartController, {} as ChartCellState);
  const list: ScaleUser[] = [];
  scales.claimSecond('test', () => list);
  return { scales, list, c: { ...chart, scales } as unknown as ChartController };
}

describe('further scales', () => {
  it('are made of what is on them, from the plot outwards', () => {
    const { scales, list } = setUp();
    expect([scales.furthers(), scales.several(), scales.hasSecond()]).toEqual([[], false, false]);
    list.push(
      { pane: 'main', series: series(300), axis: 'right3', name: 'C' },
      { pane: 'main', series: series(100), axis: 'right2', name: 'A' },
      { pane: 'main', series: series(200), axis: 'right2', name: 'B' },
      { pane: 'gone', series: series(1), axis: 'left2', name: 'D' },
      { pane: 'main', series: null, axis: 'left2', name: 'not loaded' },
    );
    expect(scales.furthers().map((f) => [f.scale, f.side, f.names])).toEqual([
      ['main@right2', 'right', ['A', 'B']],
      ['main@right3', 'right', ['C']],
    ]);
    // They are no second scale: its axis at the other edge stays away.
    expect([scales.several(), scales.hasSecond()]).toEqual([true, false]);
    expect(['main@right2', 'main@2', 'ind:a@left4', 'main'].map((s) => [scales.paneOf(s), scales.axisOf(s)])).toEqual([['main', 'right2'], ['main', ''], ['ind:a', 'left4'], ['main', '']]);
    expect(scales.priceAt('main@right3', 20)).toBe(280);
  });

  it('are offered as those there are and a new one at each edge that is in use', () => {
    const { list, c } = setUp();
    const axes = (now = ''): string[] => axisChoices(c, 'main', now).map((x) => x.axis);
    expect(axes()).toEqual(['right2']);
    list.push({ pane: 'main', series: series(1), axis: 'right2' });
    expect(axes()).toEqual(['right2', 'right3']);
    // Alone on it already: another new one would be the same again.
    expect(axes('right2')).toEqual(['right2']);
    list.push({ pane: 'main', series: series(1) });
    expect(axes()).toEqual(['right2', 'right3', 'left2']);
    list.push({ pane: 'main', series: series(1), axis: 'right3' }, { pane: 'main', series: series(1), axis: 'right4' });
    expect(axes()).toEqual(['right2', 'right3', 'right4', 'left2']);
  });

  it('are one value of a form', () => {
    expect([pinValue('none', 'right2'), pinValue('none', ''), pinValue('second', 'right2')]).toEqual(['none:right2', 'none', 'second']);
    expect([readPin('none:right2'), readPin('second')]).toEqual([{ scale: 'none', axis: 'right2' }, { scale: 'second', axis: '' }]);
  });
});

it('fits a manual scale to the bars once, and leaves it manual', () => {
  const frames: FrameRequestCallback[] = [];
  vi.stubGlobal('requestAnimationFrame', (f: FrameRequestCallback) => frames.push(f));
  const auto: unknown[] = [];
  const api = { applyOptions: (o: { autoScale: boolean }) => auto.push(o.autoScale), options: () => ({ autoScale: true }) };
  const chart = {
    panes: { has: () => true, index: () => 0, ids: () => ['main'], events: { on: vi.fn() }, anchor: () => ({ priceScale: () => api }), rect: () => null },
    settings: { get: () => ({ scales: { side: 'right' }, canvas: {} }) },
    events: { on: vi.fn(), emit: vi.fn() },
    gone: false, changed: vi.fn(),
    lwc: { applyOptions: vi.fn(), priceScale: () => ({ ...api, width: () => 0 }), timeScale: () => ({ width: () => 0, options: () => ({ barSpacing: 6 }) }) },
  };
  const scales = new ScaleControl(chart as unknown as ChartController, { scale: { auto: false } } as ChartCellState);
  auto.length = 0;
  scales.fitOnce();
  scales.readBack(); // a click meanwhile must not make it automatic for good
  while (frames.length > 0) frames.shift()?.(0);
  expect([auto[0], auto.at(-1), scales.get().auto]).toEqual([true, false, false]);
  vi.unstubAllGlobals();
});
