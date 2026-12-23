// @vitest-environment happy-dom
import { beforeAll, describe, expect, it, vi } from 'vitest';
import '../chart/setup';
import '../chart/types';
import { ChartController } from '../chart/controller';
import { ComparePlugin } from '../chart/compare/manager';
import { chartPlugins, registerChartPlugin, type ChartPlugin } from '../chart/plugins';
import { Legend } from '../chart/legend';
import type { MarketApi } from '../chart/loader';
import type { ChartCellState } from '../chart/state';
import { IndicatorManager } from '../indicators/manager';
import type { IndicatorApi } from '../indicators/manager-parts';
import { damaged, fullLayout, random } from '../testing/layouts';
import { parseColor } from '../ui/color';
import { normalizeLayout, storedLayout, type LayoutDoc } from './model';

const off = () => () => undefined;
const market: MarketApi = {
  bars: async (symbol, tf) => {
    const n = 300;
    const t = Array.from({ length: n }, (_, i) => 1_700_000_000 + i * 86_400);
    const c = t.map((_, i) => 100 + 10 * Math.sin(i / 9));
    return { symbol, tf, t, o: c, h: c.map((x) => x + 1), l: c.map((x) => x - 1), c, v: t.map(() => 5), more: false } as never;
  },
  info: async (symbol) => ({ symbol, timezone: 'America/New_York', decimals: 2, tick: 0.01, kind: 'stock' }) as never,
  subscribe: () => undefined,
  unsubscribe: () => undefined,
  onBar: off,
  onResumed: off,
};
const scripts: IndicatorApi = { run: () => new Promise(() => undefined), subscribe: () => undefined, onUpdate: off, onError: off };

beforeAll(() => {
  vi.stubGlobal('fetch', () => new Promise(() => undefined));
  // A canvas that takes everything: what is drawn is for the browser tests.
  const ctx = new Proxy({} as Record<string, unknown>, {
    get: (o, k) => (k === 'measureText' ? () => ({ width: 10, actualBoundingBoxAscent: 5, actualBoundingBoxDescent: 2 }) : k === 'createLinearGradient' ? () => ({ addColorStop: () => undefined }) : k === 'getImageData' ? () => ({ data: [0, 0, 0, 255] }) : (o[k as string] ?? (() => undefined))),
    set: (o, k, v) => ((o[k as string] = v), true),
  });
  // No spies: they would remember every canvas.
  HTMLCanvasElement.prototype.getContext = (() => ctx) as never;
  // As a browser answers; what is no colour makes the chart library throw.
  const computed = window.getComputedStyle.bind(window);
  window.getComputedStyle = (el, pseudo) => {
    const style = computed(el, pseudo);
    const c = parseColor((el as HTMLElement).style.color);
    return new Proxy(style, { get: (o, k) => (k === 'color' ? (c ? `rgba(${c.r}, ${c.g}, ${c.b}, ${c.a})` : '') : (Reflect.get(o, k) as unknown)) });
  };
  registerChartPlugin(() => new IndicatorManager(scripts));
  registerChartPlugin(() => new ComparePlugin(market));
});

const make = async (state: ChartCellState, plugins: ChartPlugin[]): Promise<ChartController> => {
  const host = document.createElement('div');
  document.body.append(host);
  const c = new ChartController(host, state, { api: market, theme: 'dark', plugins });
  await c.start();
  return c;
};

/** Makes every chart of it and hands back the layout as it would be stored then. */
async function open(l: LayoutDoc): Promise<LayoutDoc> {
  const all = await Promise.all(l.charts.map((state) => make(state, chartPlugins())));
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
    const c = await make(state, [manager, broken]);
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
