// @vitest-environment happy-dom
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import type { ChartCellState } from '../chart/state';
import type { DocsApi } from '../core/docs';
import { deepEqual } from '../core/equal';
import type { Doc } from '../net/types';
import { defaultLayout, sharedPart, type LayoutDoc } from './model';
import type { Workspace } from './workspace';

// Two devices change the same layout at random moments of the first seconds, over lines that are slow, answer out of order
// and break: at the end both, and the server, have what each has done. Each has places of its own, so nothing may be missing.

let random = Math.random;
const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

vi.mock('./cell', () => ({
  Cell: class {
    el = document.createElement('div');
    chart = null;
    broken = false;
    left = [];
    group = null;
    readonly state: ChartCellState;
    constructor(state: ChartCellState) {
      this.state = structuredClone(state);
    }
    get id(): string {
      return this.state.id;
    }
    snapshot = (): ChartCellState => structuredClone(this.state);
    show(): void {}
    destroy(): void {}
    setTheme(): void {}
    setLeft(): void {}
    setGroup(): void {}
  },
}));
// A chart type that is not loaded yet takes a moment, and one goes on working meanwhile.
vi.mock('../chart/types/registry', async (original) => ({ ...(await original<object>()), typesFor: () => (random() < 0.5 ? Promise.resolve() : wait(random() * 1500)) }));

/** The program twice, each with its own state, as on two devices */
async function load() {
  vi.resetModules();
  const [{ docs }, { catchUp, Resender }, { morePlugins }, { workspace }, { ApiError }] = await Promise.all([
    import('../core/docs'), import('../core/docs-later'), import('../chart/plugins'), import('./workspace'), import('../net/api-first'),
  ]);
  // Cells are made anew when their state changes, as these here have no chart that could take it over.
  morePlugins.expected = true;
  return { docs, catchUp, Resender, workspace, ApiError };
}
type Program = Awaited<ReturnType<typeof load>>;
const programs: Program[] = [];

interface Server {
  doc: Doc<LayoutDoc>;
  pages: Page[];
}

class Page {
  private line = 0;
  cut = false;
  /** What this one has done, by place */
  readonly did = new Map<string, unknown>();
  range: ChartCellState['range'];

  private readonly sender: InstanceType<Program['Resender']>;

  constructor(
    readonly n: number,
    private readonly server: Server,
    private readonly program: Program,
  ) {
    this.sender = new program.Resender(program.docs);
  }

  get ws(): Workspace {
    return this.program.workspace;
  }

  async open(): Promise<this> {
    const { server } = this;
    const { docs, workspace, ApiError } = this.program;
    const way = async (): Promise<void> => {
      await wait(20 + random() * 400);
      if (this.cut) throw new TypeError('Failed to fetch');
    };
    /** There, and back: the answer may be lost though the server has it. */
    const ask = async <T>(work: () => T): Promise<T> => {
      await way();
      const out = work();
      await way();
      return out;
    };
    const api: DocsApi = {
      list: () => ask(() => [structuredClone(server.doc)]) as never,
      revs: () => ask(() => [{ id: 'a', rev: server.doc.rev }]),
      get: () => ask(() => structuredClone(server.doc)) as never,
      put: (_kind, id, rev, data) => ask(() => {
        if (rev !== server.doc.rev) throw new ApiError(409, 'conflict', undefined, { doc: structuredClone(server.doc) });
        server.doc = { id, rev: rev + 1, updatedAt: Date.now() / 1000, data: structuredClone(data) as LayoutDoc };
        for (const other of server.pages) if (other !== this) other.hears(rev + 1);
        return structuredClone(server.doc);
      }) as never,
      del: async () => undefined,
    };
    Object.assign(docs, { api });
    const mounted = workspace.mount();
    await vi.advanceTimersByTimeAsync(3000);
    await mounted;
    // It comes later than the page, or never.
    if (random() < 0.8) setTimeout(() => docs.useKeeper(this.sender), random() * 3000);
    return this;
  }

  /** In the order in which it is said, and not at all without a connection. */
  private hears(rev: number): void {
    this.line = Math.max(this.line, Date.now() + random() * 300);
    setTimeout(() => !this.cut && this.program.docs.receive({ type: 'doc_changed', kind: 'layout', id: 'a', rev } as never), this.line - Date.now());
  }

  back(): void {
    this.cut = false;
    this.sender.resend();
    void this.program.catchUp(this.program.docs).catch(() => undefined);
  }

  private cells(): ChartCellState[] {
    return (this.ws as unknown as { cells: Array<{ state: ChartCellState }> }).cells.map((c) => c.state);
  }

  /** The first page has the symbol of one chart and the interval of the other, the second page the rest; both add indicators. */
  act(i: number): void {
    const [mine, others] = this.n === 0 ? this.cells() : this.cells().reverse();
    const what = random();
    if (what < 0.3) this.did.set('symbol', (mine.symbol = `US:P${this.n}N${i}`));
    else if (what < 0.6) this.did.set('tf', (others.tf = ['1D', '4h', '1h', '15m', '5m'].filter((x) => x !== others.tf)[Math.floor(random() * 4)]));
    else if (what < 0.8) {
      const key = `p${this.n}-${i}`;
      mine.indicators = [...mine.indicators, { key, id: 'lib:ema', visible: true } as never];
      this.did.set(key, true);
    } else this.range = mine.range = { from: 1000 + i, to: 2000 + i };
    this.ws.saveSoon();
  }

  /** What of it is missing in a layout */
  missing(l: LayoutDoc): string[] {
    const [mine, others] = this.n === 0 ? l.charts : l.charts.slice().reverse();
    return Array.from(this.did).flatMap(([k, v]) => {
      const has = k === 'symbol' ? mine.symbol : k === 'tf' ? others.tf : mine.indicators.some((x) => x.key === k);
      return has === v ? [] : [`${k} of page ${this.n}: ${String(has)}, not ${String(v)}`];
    });
  }

  close(): void {
    this.ws.unmount();
    this.program.docs.reset();
    Object.assign(this.program.docs, { keeper: null });
  }
}

/** The same numbers for the same story, on every machine */
function numbers(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let x = Math.imul(a ^ (a >>> 15), 1 | a);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 4_294_967_296;
  };
}

beforeAll(async () => void programs.push(await load(), await load()));
beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  localStorage.clear();
  random = Math.random;
  vi.useRealTimers();
});

async function story(seed: number, breaks: boolean): Promise<string[]> {
  random = numbers(seed);
  const like = defaultLayout('a', { symbol: 'US:TEST', tf: '1D' });
  const server: Server = { doc: { id: 'a', rev: 1, updatedAt: 1, data: { ...like, grid: '2h', charts: ['c1', 'c2'].map((id) => ({ ...structuredClone(like.charts[0]), id })) } }, pages: [] };
  for (const n of [0, 1]) server.pages.push(await new Page(n, server, programs[n]).open());
  for (const page of server.pages) {
    for (let i = 1 + Math.floor(random() * 5); i > 0; i--) setTimeout(() => page.act(i), random() * 5000);
    if (!breaks || random() < 0.5) continue;
    const from = random() * 4000;
    setTimeout(() => (page.cut = true), from);
    setTimeout(() => page.back(), from + 100 + random() * 4000);
  }
  await vi.advanceTimersByTimeAsync(120_000);
  const wrong: string[] = [];
  const all: Array<[string, LayoutDoc]> = [['the server', server.doc.data], ...server.pages.map((p): [string, LayoutDoc] => [`page ${p.n}`, p.ws.snapshot()])];
  for (const [where, l] of all) for (const p of server.pages) wrong.push(...p.missing(l).map((m) => `${seed}: ${where} has not ${m}`));
  for (const [where, l] of all.slice(1)) if (!deepEqual(sharedPart(l), sharedPart(server.doc.data))) wrong.push(`${seed}: ${where} and the server differ`);
  for (const p of server.pages) {
    const { range } = p.ws.snapshot().charts[p.n];
    if (p.range && !deepEqual(range, p.range)) wrong.push(`${seed}: page ${p.n} is scrolled to ${JSON.stringify(range)}`);
    p.close();
  }
  localStorage.clear();
  return wrong;
}

it.each([['a slow line', false], ['a line that breaks', true]])('what two devices change in different places is all there at the end: %s', async (_, breaks) => {
  const wrong: string[] = [];
  for (let seed = 1; seed <= 150; seed++) wrong.push(...(await story(seed, breaks)));
  expect(wrong).toEqual([]);
}, 60_000);
