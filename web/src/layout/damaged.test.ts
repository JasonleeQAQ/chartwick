// @vitest-environment happy-dom
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { ComparePlugin } from '../chart/compare/manager';
import { chartPlugins, registerChartPlugin, type ChartPlugin } from '../chart/plugins';
import { Legend } from '../chart/legend';
import { IndicatorManager } from '../indicators/manager';
import type { IndicatorApi } from '../indicators/manager-parts';
import { makeChart, market, never, stubBrowser } from '../testing/chart';
import { damaged, fullLayout, random } from '../testing/layouts';
import { normalizeLayout, storedLayout, type LayoutDoc } from './model';

const scripts: IndicatorApi = { run: () => new Promise(() => undefined), subscribe: () => undefined, onUpdate: never, onError: never, onResumed: never };

beforeAll(() => {
  stubBrowser();
  registerChartPlugin(() => new IndicatorManager(scripts));
  registerChartPlugin(() => new ComparePlugin(market));
});

/** Makes every chart of it and hands back the layout as it would be stored then. */
async function open(l: LayoutDoc): Promise<LayoutDoc> {
  const all = await Promise.all(l.charts.map((state) => makeChart(state, chartPlugins())));
  // Drawn, too: an error there would fail the test.
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r))));
  const charts = all.map((c) => {
    expect(c.data.length, 'bars').toBeGreaterThan(0);
    expect(c.left.filter((x) => x.error), 'nothing may throw').toEqual([]);
    const state = c.snapshot();
    c.destroy();
    return state;
  });
  document.body.replaceChildren();
  return storedLayout({ ...l, charts });
}

const JSONED = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

describe('a stored layout', () => {
  it('that is whole comes back whole', async () => {
    const l = normalizeLayout(fullLayout());
    expect(l.left).toBeUndefined();
    expect(l.charts.flatMap((c) => c.left ?? [])).toEqual([]);
    const again = normalizeLayout(JSONED(await open(l)));
    expect(again.charts[0].indicators).toEqual(l.charts[0].indicators);
    expect(again.charts[0].settings).toEqual(l.charts[0].settings);
    expect(again.charts[0].panes?.map((p) => p.id)).toEqual(l.charts[0].panes?.map((p) => p.id));
  });

  it.each([
    ['pieces of wrong types', { grid: 4, sizes: 'wide', sync: { symbol: 'yes' }, active: 'first', name: ['x'] }],
    ['no charts', { charts: undefined }],
    ['charts that are none', { charts: ['a', 7, null, [1]] }],
    ['a version from the past', { v: 0, version: 1, charts: [{ symbol: 'AAPL', interval: 'D', studies: ['ema'] }] }],
    ['a version from the future', { version: 99, grid: '32', charts: [{ id: 'c1', symbol: 'US:AAPL', tf: '1D', type: 'hologram', session: 'overnight', dimensions: 4, indicators: [{ key: 'a', id: 'lib:rsi', scale: 'third' }] }] }],
  ])('with %s opens', async (_name, over) => {
    const l = normalizeLayout({ ...fullLayout(), ...over });
    await open(l);
  });

  it('with missing, unknown and doubled panes opens', async () => {
    const doc = fullLayout() as unknown as LayoutDoc;
    doc.charts[0].panes = [{ id: 'ind:rsi', stretch: NaN }, { id: 'ind:rsi', stretch: 1e300 }, { id: 'nobody', stretch: 1 }, { id: 'ind:gone', stretch: 1 }] as never;
    doc.charts[0].secondScales = { 'ind:gone': { mode: 'log' }, nobody: { ratio: 1e300 } } as never;
    const out = await open(normalizeLayout(doc));
    expect(out.charts[0].indicators).toHaveLength(4);
  });

  it('keeps what threw, and its pane, until the user removes it', async () => {
    vi.spyOn(console, 'warn').mockReturnValue();
    const [state] = normalizeLayout(fullLayout()).charts;
    const manager = new IndicatorManager(scripts);
    const legend = vi.spyOn(Legend.prototype, 'add').mockImplementationOnce(() => {
      throw new Error('no room');
    });
    const broken: ChartPlugin = {
      id: 'broken',
      attach: () => {
        throw new Error('no luck');
      },
    };
    const c = await makeChart(state, [manager, broken]);
    legend.mockRestore();
    expect(manager.list().map((i) => i.key)).toEqual(['rsi', 'macd', 'vp']);
    expect(c.left.map((l) => [l.path.join('.'), l.error])).toEqual([['indicators', 'no room'], ['plugin.broken', 'no luck']]);
    const stored = (): LayoutDoc => storedLayout({ ...normalizeLayout(null), charts: [c.snapshot()] });
    expect(stored().charts[0].indicators.map((i) => i.key)).toEqual(['ema', 'rsi', 'macd', 'vp']);
    // Nothing of a feature that is not there is lost either.
    expect(stored().charts[0].compares).toEqual(state.compares);
    expect(stored().charts[0].panes).toEqual(state.panes);
    c.dropLeft(c.left.filter((l) => l.path[0] === 'indicators'));
    expect(stored().charts[0].indicators.map((i) => i.key)).toEqual(['rsi', 'macd', 'vp']);
    c.destroy();
  });

  it('with random damage opens, and nothing of it is lost', async () => {
    const next = random(20261223);
    for (let i = 0; i < 250; i++) {
      const raw = damaged(fullLayout(), next);
      try {
        const l = normalizeLayout(raw);
        const stored = JSONED(await open(l));
        // What could not be taken over is found again in what is stored.
        const paths = (x: LayoutDoc): string[] => [...(x.left ?? []), ...x.charts.flatMap((c) => c.left ?? [])].filter((y) => y.path[0] !== 'panes').map((y) => JSON.stringify([y.path, y.raw]));
        expect(paths(normalizeLayout(stored)).sort()).toEqual(paths(l).sort());
        expect(normalizeLayout(stored).unread).toEqual(l.unread);
      } catch (err) {
        throw new Error(`change ${i}: ${JSON.stringify(raw).slice(0, 6000)}`, { cause: err });
      }
    }
  }, 240_000);
});
