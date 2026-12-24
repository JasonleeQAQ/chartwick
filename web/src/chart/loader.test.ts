import { afterEach, describe, expect, it, vi } from 'vitest';
import { Emitter } from '../core/events';
import type { BarsResponse, WSBarMsg } from '../net/types';
import type { ChartController } from './controller';
import { BarLoader, LATE_MS, viewStart, type MarketApi } from './loader';

describe('where a view begins', () => {
  it('inside the history: as asked', () => {
    expect(viewStart(40, 90, false)).toBe(40);
    expect(viewStart(40, 90, true)).toBe(40);
  });

  it('before the history: a few empty bars, unless another chart shows more of them', () => {
    expect(viewStart(-145, 330, false)).toBe(-5);
    expect(viewStart(-145, 330, true)).toBe(-145);
  });

  it('never leaves the bars less than half of the view, nor asks for a view without any', () => {
    expect(viewStart(-9000, 300, true)).toBe(-300);
    expect(viewStart(-900, -400, true)).toBe(-5);
  });
});

describe('while the bars of another symbol are on their way', () => {
  const setup = () => {
    let answer: (r: BarsResponse) => void = () => undefined;
    let live: (m: WSBarMsg) => void = () => undefined;
    const data = { length: 1, setCutoff: vi.fn(), setAll: vi.fn(), applyLive: vi.fn() };
    const c = {
      id: 'c', symbol: 'US:B', tf: '1D', session: undefined, adj: undefined, replay: null, info: null, data,
      events: new Emitter<Record<string, unknown>>(),
      adopt: (symbol: string) => (c.symbol = symbol), quietly: (f: () => void) => f(), showLatest: vi.fn(), setInfo: vi.fn(), blank: vi.fn(), scales: { fitOnce: vi.fn() },
    };
    const api = {
      onBar: (f: typeof live) => ((live = f), () => undefined),
      onResumed: () => () => undefined,
      subscribe: vi.fn(), unsubscribe: vi.fn(),
      info: () => new Promise(() => undefined),
      bars: () => new Promise<BarsResponse>((ok) => (answer = ok)),
    };
    const loader = new BarLoader(c as unknown as ChartController, api as unknown as MarketApi);
    const tick = (symbol: string): void => live({ type: 'bar', symbol, tf: '1D', t: 5, o: 1, h: 1, l: 1, c: 1, v: 1 } as unknown as WSBarMsg);
    const reply = (symbol: string): void => answer({ symbol, tf: '1D', t: [1], o: [1], h: [1], l: [1], c: [1], v: [1], more: false } as unknown as BarsResponse);
    return { c, data, loader, tick, reply };
  };

  it('its live price does not go into the bars that are still there', async () => {
    const { c, data, loader, tick, reply } = setup();
    const done = loader.load({});
    expect(loader.stale).toBe(true);
    tick('US:B');
    expect(data.applyLive).not.toHaveBeenCalled();
    reply('US:B');
    await done;
    expect(loader.stale).toBe(false);
    expect(c.scales.fitOnce).toHaveBeenCalledOnce();
    tick('US:B');
    expect(data.applyLive).toHaveBeenCalledOnce();
    c.symbol = 'US:C';
    expect(loader.stale).toBe(true);
  });

  describe('that take a while', () => {
    afterEach(() => vi.useRealTimers());
    const slow = () => {
      vi.useFakeTimers();
      const s = setup();
      const late: unknown[] = [];
      s.c.events.on('late', (on) => late.push(on));
      return { ...s, late };
    };

    it('takes the old ones away, and nothing when they come at once', async () => {
      const { c, loader, reply, late } = slow();
      let done = loader.load({});
      await vi.advanceTimersByTimeAsync(LATE_MS - 1);
      reply('US:B');
      await done;
      await vi.advanceTimersByTimeAsync(LATE_MS * 2);
      expect([c.blank.mock.calls.length, late]).toEqual([0, []]);
      c.symbol = 'US:C';
      done = loader.load({});
      await vi.advanceTimersByTimeAsync(LATE_MS);
      expect([c.blank.mock.calls.length, late, loader.late]).toEqual([1, [true], true]);
      reply('US:C');
      await done;
      expect([late, loader.late, loader.busy]).toEqual([[true, false], false, false]);
    });

    it('leaves those of another interval of the symbol', async () => {
      const { c, loader, reply, late } = slow();
      let done = loader.load({});
      reply('US:B');
      await done;
      done = loader.load({});
      await vi.advanceTimersByTimeAsync(LATE_MS);
      expect([c.blank.mock.calls.length, late, loader.stale]).toEqual([0, [true], false]);
      reply('US:B');
      await done;
      expect(late).toEqual([true, false]);
    });

    it('does not wait anew with every symbol somebody passes', async () => {
      const { c, loader, late } = slow();
      for (const symbol of ['US:C', 'US:D', 'US:E', 'US:F']) {
        c.symbol = symbol;
        void loader.load({});
        await vi.advanceTimersByTimeAsync(LATE_MS / 3);
      }
      expect([c.blank.mock.calls.length > 0, late[0]]).toEqual([true, true]);
      loader.destroy();
    });
  });

  it('the name the server gives it is no other symbol', async () => {
    const { c, loader, reply } = setup();
    c.symbol = 'b';
    const done = loader.load({});
    reply('US:B');
    await done;
    expect([c.symbol, loader.stale]).toEqual(['US:B', false]);
  });
});
