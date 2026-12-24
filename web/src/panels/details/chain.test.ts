// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { COIN_FIGURES, COINS } from '../../indicators/coin-figures';
import coinMessages from '../../indicators/coin-figure-messages';
import { offers } from '../../indicators/offers';
import { settingNames } from '../../indicators/option-names';
import { optionName, readVariant } from '../../indicators/variants';
import type { IndicatorInfo } from '../../net/types';
import type { Chain, ChainFigure, Kinds } from './api';
import type { Ctx, Item } from './block';
import { chainBlock, chainText, dayOf, hashText, pathOf } from './chain';
import './company-messages';

const figure = (id: string, more: Partial<ChainFigure> = {}): ChainFigure => ({ id, date: '2026-12-22', value: 3e6, days: [1e6, null, 3e6], ...more });

/** What the block draws for a symbol of which the book has these */
function draw(chain: Chain | null, o: { last?: number; price?: number; kind?: string; redraw?: () => void } = {}) {
  const items: Item[] = [];
  const c = {
    symbol: 'BTCUSDT',
    info: { kind: o.kind ?? 'crypto', currency: 'USDT' },
    width: 300,
    large: false,
    quote: () => (o.last ? { last: o.last } : undefined),
    get: (kind: keyof Kinds) => (kind === 'chain' ? { asOf: 1, data: chain } : { asOf: 1, data: { price: o.price ?? null } }),
    price: String,
    item: (el: Element, of: () => Item) => {
      items.push(of());
      return el;
    },
  } as unknown as Ctx;
  const block = chainBlock(o.redraw ?? (() => undefined));
  const show = (): HTMLElement | null => {
    const d = block.draw(c);
    if (d === null || typeof d === 'string') return null;
    const el = document.createElement('div');
    for (const x of d.body as unknown[]) if (x instanceof Node) el.append(x);
    return el;
  };
  return { show, items };
}

describe('figures of a coin', () => {
  it('are written with what they are of', () => {
    expect(COIN_FIGURES.map(([id]) => chainText(id, 2_500_000, 'BTC'))).toEqual(['2.50M USD', '2.50M USD', '2.50M USD', '2.50M BTC', '2.50M', '2.50M', '2.50M', '2.50 EH/s', '2500000.00']);
    expect([155.08, 2142.5, 890_407_008, 5e12].map(hashText)).toEqual(['155.08 TH/s', '2.14 PH/s', '890.41 EH/s', '5000.00 ZH/s']);
  });

  it('are drawn with a gap where a day is not known', () => {
    expect(pathOf([1, 2, null, 4, 5], (i) => i, (v) => v)).toBe('M0.0 1.0L1.0 2.0M3.0 4.0L4.0 5.0');
    expect([0, 2].map((i) => dayOf(figure('fees'), i))).toEqual(['2026-12-20', '2026-12-22']);
  });

  it('are rows that choose what the picture shows, each with its script', () => {
    const redraw = vi.fn();
    const { show, items } = draw({ code: 'BTC', figures: [figure('fees', { sum: 9e7, change: -12.34 }), figure('supply', { date: '2026-12-10' }), figure('new one')], sources: ['x'] }, { redraw });
    const el = show();
    const rows = Array.from(el?.querySelectorAll<HTMLElement>('.dt-pick') ?? []);
    expect(rows.map((r) => r.textContent)).toEqual(['Fees3.00M USD-12.3%', 'Supply, 2026-12-103.00M BTC']);
    expect(rows[0].dataset.tip).toBe('2026-12-22, UTC. 30 days: 90.00M USD, -12.3% on the 30 days before');
    expect(items.at(-1)?.plots).toEqual([{ id: COINS, name: 'Supply', inputs: { Figure: 'Supply' } }]);
    rows[1].click();
    expect(redraw).toHaveBeenCalledOnce();
    expect(show()?.querySelector('.dt-pick.on')?.getAttribute('data-figure')).toBe('supply');
  });

  it('are not those of another coin with the same code, nor of a stock', () => {
    const chain = { code: 'UNI', figures: [figure('fees')], sources: [] };
    expect(draw(chain, { last: 100, price: 95 }).show()).not.toBeNull();
    expect(draw(chain, { last: 100, price: 5 }).show()).toBeNull();
    expect(draw(chain, { kind: 'stock' }).show()).toBeNull();
    expect(draw(null).show()).toBeNull();
    expect(draw({ ...chain, figures: [] }).show()).toBeNull();
  });

  it('are offered one by one among the indicators, and named by what is chosen', () => {
    const list = offers([{ id: COINS, name: 'Coin Figures', nameZh: '币的链上数据', inputs: [] } as unknown as IndicatorInfo]);
    expect(list.map((i) => readVariant(i.id).inputs?.Figure)).toEqual(COIN_FIGURES.map((f) => f[1]));
    expect(new Set(list.map((i) => i.nameZh)).size).toBe(COIN_FIGURES.length);
    const name = settingNames.get(COINS);
    expect([name?.((k) => (k === 'Figure' ? 'Hash rate' : '1')), name?.((k) => (k === 'Figure' ? 'Fees' : '7'))]).toEqual(['Hash rate', 'Fees, mean of 7 days']);
    expect(optionName(COINS, 'Hash rate')).toBe('Hash rate');
  });

  it('have a name in both languages', () => {
    for (const [id] of COIN_FIGURES) for (const l of ['en', 'zh'] as const) expect((coinMessages[l] as Record<string, string>)[`chain.${id}`]).toBeTruthy();
  });
});
