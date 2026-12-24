import { afterEach, describe, expect, it, vi } from 'vitest';
import { Emitter } from '../core/events';
import type { BarsQuery } from '../net/api-first';
import type { Bar, BarsResponse, WSBarMsg } from '../net/types';
import type { ChartController } from './controller';
import { ChartData } from './data';
import { BarLoader, LATE_MS, viewStart, type MarketApi, type ReplayGate } from './loader';
import { Mender } from './mend';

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
    let resumed = (): void => undefined;
    const asked = vi.fn();
    const data = { length: 1, setCutoff: vi.fn(), setAll: vi.fn(), applyLive: vi.fn(), append: vi.fn(), allSourceBars: () => [{ time: 1 }] };
    const c = {
      id: 'c', symbol: 'US:B', tf: '1D', session: undefined, adj: undefined, replay: null, info: null, data,
      events: new Emitter<Record<string, unknown>>(),
      adopt: (symbol: string) => (c.symbol = symbol), quietly: (f: () => void) => f(), showLatest: vi.fn(), setInfo: vi.fn(), blank: vi.fn(), lwc: { timeScale: () => ({ scrollToRealTime: () => undefined }) },
    };
    const api = {
      onBar: (f: typeof live) => ((live = f), () => undefined),
      onResumed: (f: () => void) => ((resumed = f), () => undefined),
      subscribe: vi.fn(), unsubscribe: vi.fn(),
      info: () => new Promise(() => undefined),
      bars: () => (asked(), new Promise<BarsResponse>((ok) => (answer = ok))),
    };
    const loader = new BarLoader(c as unknown as ChartController, api as unknown as MarketApi);
    new Mender(c as unknown as ChartController, loader);
    const tick = (symbol: string): void => live({ type: 'bar', symbol, tf: '1D', t: 5, o: 1, h: 1, l: 1, c: 1, v: 1 } as unknown as WSBarMsg);
    const reply = (symbol: string): void => answer({ symbol, tf: '1D', t: [1], o: [1], h: [1], l: [1], c: [1], v: [1], more: false } as unknown as BarsResponse);
    return { c, data, loader, tick, reply, asked, resume: () => resumed() };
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
    expect(data.applyLive).toHaveBeenCalledOnce(); // now it has its place
    tick('US:B');
    expect(data.applyLive).toHaveBeenCalledTimes(2);
    c.symbol = 'US:C';
    expect(loader.stale).toBe(true);
  });

  it('a connection that is back asks for them anew, and does not add them to those that are still there', async () => {
    const { c, data, loader, reply, asked, resume } = setup();
    void loader.load({ keepSpacing: true });
    resume();
    expect(asked).toHaveBeenCalledTimes(2);
    reply('US:B');
    await vi.waitFor(() => expect(loader.busy).toBe(false));
    expect([data.setAll.mock.calls.length, data.append.mock.calls.length, c.showLatest.mock.calls.length]).toEqual([1, 0, 0]);
    resume();
    expect(asked).toHaveBeenCalledTimes(3);
    reply('US:B');
    await vi.waitFor(() => expect(data.append).toHaveBeenCalledOnce());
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

describe('a live bar that is here before an older answer', () => {
  type Row = [t: number, close: number, volume: number];
  const setup = async (mended = true) => {
    const answers: Array<{ ok: (r: BarsResponse) => void; no: (e: Error) => void }> = [];
    let live: (m: WSBarMsg) => void = () => undefined;
    let resumed = (): void => undefined;
    const asked: BarsQuery[] = [];
    const data = new ChartData();
    const view = { from: () => data.length - 100, held: [] as number[], times: null as { from: number; to: number } | null };
    const c = {
      id: 'c', symbol: 'US:B', tf: '1m', session: undefined, adj: undefined, replay: null as ReplayGate | null, info: { symbol: 'US:B' }, data,
      events: new Emitter<Record<string, unknown>>(), adopt: () => undefined, quietly: (f: () => void) => f(), showLatest: () => undefined,
      held: () => view.held, visibleTimeRange: () => view.times, time: { timeToLogical: () => null },
      get atLatest() {
        return view.times === null;
      },
      lwc: { timeScale: () => ({ scrollToRealTime: () => undefined, getVisibleLogicalRange: () => ({ from: view.from(), to: data.length }) }) },
    };
    const loader = new BarLoader(c as unknown as ChartController, {
      onBar: (f: typeof live) => ((live = f), () => undefined),
      onResumed: (f: () => void) => ((resumed = f), () => undefined),
      subscribe: () => undefined, unsubscribe: () => undefined, info: () => new Promise(() => undefined),
      bars: (_s: string, _tf: string, q: BarsQuery) => new Promise<BarsResponse>((ok, no) => (asked.push(q), answers.push({ ok, no }))),
    } as unknown as MarketApi);
    const mend = (): Mender => new Mender(c as unknown as ChartController, loader);
    if (mended) mend();
    const tick = (...[t, price, v]: Row): void => live({ type: 'bar', symbol: 'US:B', tf: '1m', t, o: 60, h: Math.max(60, price), l: Math.min(60, price), c: price, v } as unknown as WSBarMsg);
    /** `more`: there are older ones */
    const answer = async (more: boolean, ...rows: Row[]): Promise<void> => {
      const col = (f: (r: Row) => number): number[] => rows.map(f);
      answers.shift()?.ok({ symbol: 'US:B', tf: '1m', more, t: col((r) => r[0]), o: col(() => 60), h: col((r) => Math.max(60, r[1])), l: col((r) => Math.min(60, r[1])), c: col((r) => r[1]), v: col((r) => r[2]) } as unknown as BarsResponse);
      await new Promise((r) => setTimeout(r));
    };
    const reply = (...rows: Row[]): Promise<void> => answer(false, ...rows);
    const closes = (): number[] => data.allSourceBars().map((b) => b.close);
    return { c, data, view, asked, mend, loader, tick, reply, answer, closes, last: () => answers.unshift(...answers.splice(-1)), resume: () => resumed(), waiting: () => answers.length, refuse: () => answers.shift()?.no(new Error('gone')) };
  };

  it('keeps its price after a break', async () => {
    const { loader, tick, reply, closes, resume } = await setup();
    void loader.load({});
    await reply([60, 61, 5], [120, 61.78, 5]);
    resume();
    tick(120, 66.6, 5);
    await reply([60, 61, 5], [120, 61.78, 5]); // written before the price came
    expect(closes()).toEqual([61, 66.6]);
    // One bar was closed, and the next has begun meanwhile.
    resume();
    tick(120, 67, 9);
    tick(180, 68, 1);
    await reply([60, 61, 5], [120, 66.6, 5]);
    expect(closes()).toEqual([61, 67, 68]);
  });

  it('counts when the first bars are still on their way', async () => {
    const { loader, tick, reply, closes } = await setup();
    void loader.load({});
    tick(120, 66.6, 5);
    expect(closes()).toEqual([]);
    await reply([60, 61, 5], [120, 61.78, 5]);
    expect(closes()).toEqual([61, 66.6]);
  });

  it('does not take the place of a newer answer', async () => {
    const { loader, tick, reply, closes, resume } = await setup();
    void loader.load({});
    await reply([60, 61, 5]);
    resume();
    tick(60, 62, 6);
    await reply([60, 63, 9], [120, 64, 1]);
    expect(closes()).toEqual([63, 64]);
    resume();
    tick(120, 65, 2);
    await reply([60, 63, 9], [120, 61, 4]); // more was traded in it
    expect(closes()).toEqual([63, 61]);
  });

  it('does not make the chart longer for ever, and takes nothing away that is looked at', async () => {
    const { data, view, loader, tick, reply } = await setup();
    void loader.load({});
    await reply([60, 61, 5]);
    let t = 60;
    let most = 0;
    const live = (n: number): void => {
      for (let i = 0; i < n; i++) {
        tick((t += 60), 62, 1);
        most = Math.max(most, data.length);
      }
    };
    live(30_000);
    expect(most).toBeLessThanOrEqual(10_000);
    expect([data.length >= 5000, data.more, data.last?.time]).toEqual([true, true, t]);
    view.from = () => 1500;
    const first = data.bars[0].time;
    live(8000);
    expect(data.bars[0].time).toBe(first);
    view.from = () => data.length - 100;
    live(1);
    expect(data.length).toBeLessThanOrEqual(10_000);
    loader.destroy();
  });

  it('keeps what a drawing counts from, until there are far too many', async () => {
    const { data, view, loader, tick, reply } = await setup();
    void loader.load({});
    await reply([60, 61, 5]);
    let t = 60;
    const live = (n: number): void => {
      for (let i = 0; i < n; i++) tick((t += 60), 62, 1);
    };
    live(100);
    view.held = [30, 60 * 50, Infinity];
    live(17_000);
    expect(data.bars[0].time).toBeLessThanOrEqual(60 * 50);
    live(3000);
    expect(data.length).toBeLessThan(15_000);
    loader.destroy();
  });

  it('puts what a long break left out into its place, and leaves the view alone', async () => {
    const { data, asked, loader, tick, answer, closes, resume } = await setup();
    void loader.load({});
    await answer(true, [60, 61, 5], [120, 62, 5]);
    const load = vi.spyOn(loader, 'load');
    const reasons: string[] = [];
    data.events.on('change', (x) => reasons.push(x.reason));
    resume();
    tick(900, 69, 1);
    await answer(true, [780, 67, 5], [840, 68, 5]);
    expect(asked.at(-1)).toMatchObject({ before: 780, limit: 5000 });
    expect(closes()).toEqual([61, 62, 69]);
    await answer(true, [60, 61, 5], [120, 62, 6], [180, 63, 5]);
    expect(closes()).toEqual([61, 62, 63, 67, 68, 69]);
    expect([load.mock.calls.length, asked.length, reasons]).toEqual([0, 3, ['live', 'newer', 'live']]);
  });

  it('fills the gap of a break that came before the part that fills gaps', async () => {
    const { mend, asked, loader, tick, reply, resume } = await setup(false);
    void loader.load({});
    await reply([60, 61, 5], [120, 62, 5]);
    resume();
    tick(240, 64, 1);
    expect(asked.length).toBe(1);
    mend();
    await reply([180, 63, 5], [240, 64, 1]);
    expect(asked.length).toBe(3); // 120 is not in it yet
    loader.destroy();
    const again = await setup(false);
    void again.loader.load({});
    await again.reply([60, 61, 5], [120, 62, 5]);
    again.resume();
    again.tick(240, 64, 1);
    again.mend();
    await again.reply([120, 62, 5], [180, 63, 5], [240, 64, 1]);
    expect(again.closes()).toEqual([61, 62, 63, 64]);
  });

  it('starts over where it is looked at when far too much is missing', async () => {
    for (const times of [{ from: 60, to: 120 }, null]) {
      const { view, asked, loader, answer, resume } = await setup();
      void loader.load({});
      await answer(true, [60, 61, 5], [120, 62, 5]);
      const load = vi.spyOn(loader, 'load').mockResolvedValue();
      view.times = times;
      resume();
      for (const t of [9000, 8000, 7000]) await answer(true, [t, 67, 5]);
      expect([asked.length, load.mock.calls]).toEqual([4, [[times ? { range: times } : { keepSpacing: true }]]]);
      loader.destroy();
    }
  });

  it('hides no hole: one that cannot be filled starts over, although a live bar was first', async () => {
    const { loader, tick, reply, closes, resume } = await setup();
    void loader.load({});
    await reply([60, 61, 5], [120, 62, 5]);
    resume();
    tick(900, 69, 1); // before the answer, which does not reach back to the bars there are
    await reply([780, 67, 5], [840, 68, 5]);
    expect(closes()).toEqual([61, 62, 69]);
    await reply([780, 67, 5], [840, 68, 5], [900, 69, 1]);
    expect(closes()).toEqual([67, 68, 69]);
  });

  it('leaves a chart alone that went to a date while the missed bars were on their way', async () => {
    const { data, asked, loader, reply, answer, last, waiting, closes, resume } = await setup();
    const now = 60_000_000;
    void loader.load({});
    await answer(true, [now, 61, 5], [now + 60, 62, 5]);
    resume();
    void loader.showRange(600, 660);
    expect(asked.length).toBe(3);
    last(); // the date answers first
    await answer(false, [600, 40, 5], [660, 41, 5]);
    expect([closes(), data.hasNewer]).toEqual([[40, 41], true]);
    await reply([now, 61, 5], [now + 60, 62, 5], [now + 120, 63, 5]);
    // Today's bars behind them would be a hole nobody fills.
    expect([closes(), data.hasNewer, waiting()]).toEqual([[40, 41], true, 0]);
  });

  it('shows a replay that began meanwhile nothing of its future', async () => {
    const { c, data, loader, reply, waiting, closes, resume } = await setup();
    void loader.load({});
    await reply([60, 61, 5], [120, 62, 5], [180, 63, 5]);
    resume();
    c.replay = { time: 180, seal: (bars) => Promise.resolve(bars) };
    data.setCutoff(180);
    await reply([60, 61, 5], [120, 62, 5], [180, 63, 5], [240, 64, 5]);
    expect([closes(), waiting()]).toEqual([[61, 62], 0]);
  });

  it('nor a page of newer bars, nor a date that was gone to', async () => {
    for (const goes of ['page', 'date']) {
      const { c, data, loader, tick, answer, waiting, closes } = await setup();
      const now = 60_000_000;
      void loader.load({});
      await answer(true, [now, 61, 5]);
      const at = goes === 'page' ? 600 : 6000;
      void loader.showRange(600, 660);
      await answer(true, [600, 40, 5], [660, 41, 5], [720, 42, 5]);
      if (goes === 'page') c.events.emit('range', { from: 0, to: 3 });
      else void loader.showRange(now + 60, now + 120);
      expect(waiting()).toBe(1);
      const seal = (bars: Bar[]): Promise<Bar[]> => Promise.resolve(bars);
      c.replay = { time: 720, seal };
      data.setCutoff(720);
      await answer(true, [at + 60, 41, 5], [at + 120, 42, 5], [at + 180, 43, 5]);
      expect(closes()).toEqual([40, 41]);
      tick(780, 44, 1);
      expect(closes()).toEqual([40, 41]);
      loader.destroy();
    }
  });

  describe('when the bars that were missed do not come', () => {
    afterEach(() => vi.useRealTimers());

    it('asks again by itself, and knows where the hole begins', async () => {
      const { loader, tick, reply, refuse, waiting, closes, resume } = await setup();
      void loader.load({});
      await reply([60, 61, 5], [120, 62, 5]);
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      resume();
      tick(240, 64, 1);
      refuse();
      await vi.advanceTimersByTimeAsync(4_000);
      tick(300, 65, 1);
      expect([waiting(), closes()]).toEqual([0, [61, 62, 64, 65]]);
      await vi.advanceTimersByTimeAsync(2_000);
      expect(waiting()).toBe(1);
      vi.useRealTimers();
      await reply([120, 62, 5], [180, 63, 5], [240, 64, 5], [300, 65, 1]);
      expect(closes()).toEqual([61, 62, 63, 64, 65]);
      expect(waiting()).toBe(0);
    });

    it('asks for those the server itself had not heard of, once a minute at most', async () => {
      const { loader, tick, reply, waiting, closes } = await setup();
      void loader.load({});
      await reply([60, 61, 5], [120, 62, 5]);
      vi.useFakeTimers();
      tick(180, 63, 1);
      await vi.advanceTimersByTimeAsync(0);
      expect(waiting()).toBe(0);
      tick(360, 66, 1);
      await vi.advanceTimersByTimeAsync(0);
      expect(waiting()).toBe(1);
      const answered = reply([180, 63, 5], [240, 64, 5], [300, 65, 5], [360, 66, 1]);
      await vi.advanceTimersByTimeAsync(0);
      await answered;
      expect(closes()).toEqual([61, 62, 63, 64, 65, 66]);
      // Nothing was traded for a while, again and again: one question.
      for (const t of [540, 720, 900, 1080]) {
        tick(t, 70, 1);
        await vi.advanceTimersByTimeAsync(10_000);
      }
      expect(waiting()).toBe(0);
      await vi.advanceTimersByTimeAsync(20_000);
      expect(waiting()).toBe(1);
    });

    it('asks again when the answer has them not either, and a live bar came meanwhile', async () => {
      const { loader, tick, reply, waiting, closes } = await setup();
      void loader.load({});
      await reply([60, 61, 5], [120, 62, 5]);
      vi.useFakeTimers();
      const answer = async (...rows: Row[]): Promise<void> => {
        const done = reply(...rows);
        await vi.advanceTimersByTimeAsync(0);
        await done;
      };
      tick(540, 69, 1);
      await vi.advanceTimersByTimeAsync(0);
      expect(waiting()).toBe(1);
      tick(600, 70, 1);
      await answer([60, 61, 5], [120, 62, 5]);
      expect(closes()).toEqual([61, 62, 69, 70]);
      tick(660, 71, 1);
      await vi.advanceTimersByTimeAsync(50_000);
      expect(waiting()).toBe(0);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(waiting()).toBe(1);
      await answer([120, 62, 5], [180, 63, 5], [240, 64, 5], [300, 65, 5], [360, 66, 5], [420, 67, 5], [480, 68, 5], [540, 69, 5], [600, 70, 5], [660, 71, 1]);
      expect(closes()).toEqual([61, 62, 63, 64, 65, 66, 67, 68, 69, 70, 71]);
      await vi.advanceTimersByTimeAsync(300_000);
      expect(waiting()).toBe(0);
    });

    it('keeps the live bars while the server goes on without them', async () => {
      const { loader, tick, reply, asked, waiting, closes } = await setup();
      void loader.load({});
      await reply([60, 61, 5], [120, 62, 5]);
      vi.useFakeTimers();
      const live: number[] = [];
      for (let i = 0; i < 20; i++) {
        tick(600 + 60 * i, 100 + i, 1);
        live.push(100 + i);
        await vi.advanceTimersByTimeAsync(30_000);
        if (waiting() > 0) {
          const done = reply([60, 61, 5], [120, 62, 5]);
          await vi.advanceTimersByTimeAsync(0);
          await done;
        }
        expect(closes()).toEqual([61, 62, ...live]);
        await vi.advanceTimersByTimeAsync(30_000);
      }
      expect(asked.length).toBeLessThanOrEqual(22); // the first bars, at once, and then once a minute
      loader.destroy();
    });

    it('leaves it to a new symbol, and to a chart that is gone', async () => {
      const { loader, reply, refuse, waiting, resume } = await setup();
      void loader.load({});
      await reply([60, 61, 5]);
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      resume();
      refuse();
      await vi.advanceTimersByTimeAsync(0);
      loader.destroy();
      await vi.advanceTimersByTimeAsync(600_000);
      expect(waiting()).toBe(0);
    });
  });
});
