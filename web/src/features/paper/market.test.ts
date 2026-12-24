// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChartController } from '../../chart/controller';
import { contextMenus } from '../../core/contextmenu';
import { quotes } from '../../net/market';
import type { QuoteItem } from '../../net/types';
import { orderAt } from './actions';
import { list } from './commands';
import { marketOf, priced, rateOf, symbolsOn, toMarket } from './market';
import { registerPaperMenus } from './menus';

const openTicket = vi.hoisted(() => vi.fn());
vi.mock('./ticket', () => ({ openTicket }));

const YEN = 'US:AAPL*FX:USDJPY';
const chart = (symbol: string, more: object = {}): ChartController =>
  ({ symbol, info: null, replay: null, stale: false, data: { allSourceBars: () => [{ close: 30000 }] }, tick: () => 0.5, roundToTick: (p: number) => Math.round(p * 2) / 2, ...more }) as unknown as ChartController;

describe('what a chart trades', () => {
  let off = (): void => undefined;
  beforeEach(() => {
    off = quotes.subscribe(['FX:USDJPY'], () => undefined);
    quotes.receive([{ symbol: 'FX:USDJPY', last: 150 } as QuoteItem]);
  });
  afterEach(() => off());

  it('is the market itself where the chart only shows another currency', () => {
    expect(marketOf(chart(YEN))).toEqual({ symbol: 'US:AAPL', rate: 150, text: 'JPY' });
    expect(marketOf(chart('US:AAPL/US:MSFT'))).toEqual({ symbol: 'US:AAPL/US:MSFT', rate: 1, text: '' });
    expect(symbolsOn(chart(YEN))).toEqual(['US:AAPL', YEN]);
    expect([rateOf(chart(YEN), 'US:AAPL'), rateOf(chart(YEN), YEN)]).toEqual([150, 1]);
  });

  it('takes a price on the chart back to the money of the market, on its tick', () => {
    expect(toMarket(chart(YEN), 'US:AAPL', 30000)).toBe(200);
    expect(toMarket(chart(YEN), 'US:AAPL', 30001)).toBe(200.01);
    expect(toMarket(chart('US:AAPL'), 'US:AAPL', 200.3)).toBe(200.5);
  });

  it('places the order there', () => {
    expect(orderAt(chart(YEN), 'buy', 27000)).toMatchObject({ symbol: 'US:AAPL', type: 'limit', limit: 180 });
    expect(orderAt(chart(YEN), 'buy', 33000)).toMatchObject({ symbol: 'US:AAPL', type: 'stop', stop: 220 });
  });

  it('has none while the rate is not known', () => {
    off();
    expect(orderAt(chart(YEN), 'buy', 27000)).toBeNull();
  });

  it('leaves the prices of a market that is not on the chart as they are', () => {
    quotes.receive([{ symbol: 'US:MSFT', last: 400 } as QuoteItem]);
    expect(rateOf(chart(YEN), 'US:MSFT')).toBe(1);
    expect(toMarket(chart(YEN), 'US:MSFT', 410.004)).toBe(410);
    off();
    expect(toMarket(chart(YEN), 'US:MSFT', 410), 'they need no rate').toBe(410);
  });

  describe('the form for an order', () => {
    const run = async (id: string, arg: object): Promise<unknown> => {
      openTicket.mockClear();
      await list.find((x) => x.id === id)?.run(arg);
      return openTicket.mock.calls[0]?.[1];
    };
    const plan = { side: 'long', entry: 27000, stop: 26000, target: 30000 };

    it('has the price for the symbol that is passed', async () => {
      const c = chart(YEN);
      expect(await run('paper.order', { chart: c, price: 27000 })).toMatchObject({ symbol: 'US:AAPL', side: 'buy', type: 'limit', limit: 180 });
      expect(await run('paper.order', { chart: c, price: 27000, symbol: 'US:AAPL' })).toMatchObject({ symbol: 'US:AAPL', limit: 180 });
      expect(await run('paper.order', { chart: c, price: 390, symbol: 'US:MSFT' })).toMatchObject({ symbol: 'US:MSFT', limit: 390, stop: 390 });
      expect(await run('paper.fromPosition', { chart: c, ...plan })).toMatchObject({ symbol: 'US:AAPL', limit: 180, levels: [{ tp: 200, sl: 173.33 }] });
      expect(await run('paper.fromPosition', { chart: c, symbol: 'US:MSFT', side: 'long', entry: 390, stop: 380, target: 420 })).toMatchObject({ symbol: 'US:MSFT', limit: 390, levels: [{ tp: 420, sl: 380 }] });
    });

    it('stays closed at a price while the rate is not known, and says why', async () => {
      off();
      const c = chart(YEN);
      expect(await run('paper.order', { chart: c, price: 27000 })).toBeUndefined();
      expect(document.querySelector('.toast')?.textContent).toMatch(/exchange rate/);
      expect(await run('paper.fromPosition', { chart: c, ...plan })).toBeUndefined();
      expect(await run('paper.order', { chart: c }), 'without a price it opens').toMatchObject({ symbol: 'US:AAPL', limit: undefined });
    });

    it('is not offered at a price either until then', () => {
      const stop = registerPaperMenus();
      const ids = (c: ChartController): string[] => {
        const trade = contextMenus.sections({ target: 'chart.series', chart: c, price: 27000 } as never).find((s) => s.id === 'trade');
        const of = (items: readonly unknown[]): string[] => (items.filter(Boolean) as Array<{ command: string; submenu?: unknown[] }>).flatMap((x) => (x.submenu ? of(x.submenu) : [x.command]));
        return of(trade?.items ?? []);
      };
      const c = chart(YEN, { formatPrice: String });
      expect([priced(c), ids(c)]).toEqual([true, ['paper.at', 'paper.at', 'paper.order', 'paper.pair', 'paper.pair', 'paper.order']]);
      off();
      expect([priced(c), ids(c)]).toEqual([false, []]);
      stop();
    });
  });

  it('trades what it shows in a replay, whose bars fill the orders', () => {
    expect(marketOf(chart(YEN, { replay: { time: 1 } })).symbol).toBe(YEN);
  });
});
