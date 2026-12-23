/** A layout with something of everything the page stores, and ways to damage one. Also used by the browser tests' samples. */
export const fullLayout = (): Record<string, unknown> => ({
  name: 'Everything',
  grid: '2v',
  sizes: { '': [2, 1] },
  sync: { symbol: false, interval: false, crosshair: true, time: false, range: false, drawings: false },
  active: 0,
  charts: [
    {
      id: 'c1',
      symbol: 'US:AAPL',
      tf: '1D',
      type: 'renko',
      typeOptions: { renko: { method: 'fixed', size: 2, wicks: false }, line: { color: '#ff9800', width: 3 }, baseline: { level: 40 } },
      session: 'rth',
      adj: 'splits',
      settings: {
        symbol: { up: '#00bcd4', precision: 3, timezone: 'America/New_York' },
        volume: { visible: true, height: 20 },
        status: { opacity: 40, titleMode: 'both' },
        scales: { side: 'right', highLowLine: true, date: 'dmy', rightOffset: 12 },
        canvas: { background: 'gradient', color: '#101010', color2: 'rgba(20, 30, 40, 0.5)', vertStyle: 'dotted', crosshairWidth: 2, fontSize: 13, marginTop: 10, marginBottom: 20, watermark: true },
        events: { sessionBreaks: true, sessionStyle: 'dashed', preColor: 'rgba(251, 140, 0, 0.1)' },
      },
      scale: { mode: 'log', invert: true },
      panes: [
        { id: 'main', stretch: 1 },
        { id: 'ind:macd', stretch: 0.3, scale: { auto: false, invert: true } },
        { id: 'cmp:c2', stretch: 0.2 },
        { id: 'ind:rsi', stretch: 0.25, collapsed: true },
      ],
      secondScales: { main: { mode: 'log' } },
      scaleBefore: 'normal',
      compares: [
        { key: 'c1', symbol: 'US:MSFT', color: '#9c27b0', scale: 'second', only: { from: 60, to: 86400 } },
        { key: 'c2', symbol: 'TVC:SPX', type: 'candles', pane: 'cmp:c2', width: 1 },
      ],
      indicators: [
        { key: 'ema', id: 'lib:ema', inputs: { length: 50 }, visible: true, layer: -1, styles: { items: { 'plot:0': { color: '#e91e63', width: 2, lineStyle: 'dashed' } }, precision: 2, statusInputs: false } },
        { key: 'rsi', id: 'lib:rsi', visible: true, pane: 'ind:rsi', calcTf: '1W', waitClose: true, sources: { source: { key: 'ema', plot: 0 } } },
        { key: 'macd', id: 'lib:macd', visible: true, spans: { minutes: false, hours: { from: 1, to: 4 } }, intervals: { from: '1h' }, scale: 'pane' },
        { key: 'vp', id: 'native:vrvp', inputs: { rows: 24 }, visible: false },
      ],
      barSpacing: 8,
      group: 'blue',
      range: { from: 1_700_000_000, to: 1_720_000_000 },
    },
    { id: 'c2', symbol: 'CME_MINI:ES1!', tf: '5m', type: 'candles', session: 'eth', indicators: [{ key: 'vwap', id: 'lib:vwap', visible: true }], group: 'blue' },
    { id: 'c3', symbol: 'TVC:GOLD', tf: '1W', type: 'area', indicators: [] },
  ],
});

/** The same numbers for the same seed (mulberry32). */
export function random(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let x = Math.imul(a ^ (a >>> 15), 1 | a);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

const STRANGE: readonly unknown[] = [
  null, 0, -1, 0.5, 1e-300, 1e300, -1e300, 9007199254740993, '', ' ', 'NaN', 'x', 'toString', '__proto__', '\u0000', '#12', 'rgb(', true, false,
  [], {}, [null], [[[]]], [1, 'a', {}], { id: 5 }, { key: 'ema' }, { '': {} }, { id: 'main', stretch: 'NaN' }, 'x'.repeat(5000), { left: [{ path: ['type'], raw: 1 }] },
];

/** Changes one to four places of a copy: another value, a missing or a doubled entry, two values swapped, an unknown field. */
export function damaged<T>(doc: T, next: () => number): T {
  const pick = <V>(list: readonly V[]): V => list[Math.floor(next() * list.length)];
  const root = { doc: structuredClone(doc) as unknown };
  for (let n = 1 + Math.floor(next() * 4); n > 0; n--) {
    const places: Array<[Record<string, unknown>, string]> = [];
    const walk = (o: unknown): void => {
      if (typeof o !== 'object' || o === null) return;
      for (const [k, v] of Object.entries(o)) {
        places.push([o as Record<string, unknown>, k]);
        walk(v);
      }
    };
    walk(root);
    const [at, k] = pick(places);
    const how = next();
    if (how < 0.6) at[k] = structuredClone(pick(STRANGE));
    else if (how < 0.72) {
      if (Array.isArray(at)) at.splice(Number(k), 1);
      else delete at[k];
    } else if (how < 0.84 && Array.isArray(at)) at.push(structuredClone(at[Number(k)]));
    else if (how < 0.92) {
      const [other, j] = pick(places);
      [at[k], other[j]] = [structuredClone(other[j]), structuredClone(at[k])];
    } else if (typeof at[k] === 'object' && at[k] !== null) (at[k] as Record<string, unknown>)[pick(['later', 'id', 'key', 'constructor'])] = structuredClone(pick(STRANGE));
  }
  return root.doc as T;
}
