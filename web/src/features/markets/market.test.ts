import { describe, expect, it } from 'vitest';
import { addMessages } from '../../core/i18n';
import { isCoinNumber } from './coins';
import { numberText } from './format';
import { market, MARKET_IDS, MARKETS, mt } from './market';
import { presetIds, presetScreen, readScreen, setIds } from './model';
import './movers-messages';
import './page-messages';
import { heatParts, heatQuery, readHeat, recentIds } from './state';
import { isTechnical } from './technical';
import './technical-messages';

describe('the markets', () => {
  it('shows the rank of a coin as a plain number', () => expect(numberText('rank', 7)).toBe('7'));

  it('have only columns of their own in their sets, screens and conditions', () => {
    for (const id of MARKET_IDS) {
      const m = MARKETS[id];
      for (const set of setIds(m)) expect(m.sets[set]?.filter((c) => !m.columns.includes(c)), `${id} ${set}`).toEqual([]);
      for (const p of presetIds(m)) {
        const s = presetScreen(p, m);
        expect(readScreen(JSON.parse(JSON.stringify(s)), m), `${id} ${p}`).toEqual({ ...s, where: s.where.map((w) => ({ from: undefined, to: undefined, ...w })) });
        expect(m.sets[m.presets[p]?.cols ?? 'overview'], `${id} ${p}`).toBeDefined();
      }
    }
    expect(MARKETS.stocks.numbers.some(isCoinNumber)).toBe(false);
    expect(MARKETS.funds.numbers.some(isTechnical) || MARKETS.coins.numbers.some(isTechnical)).toBe(false);
  });

  it('read what another market stored without its columns', () => {
    const s = readScreen({ sectors: ['tech', 'stable'], index: ['500'], where: [{ col: 'pe', to: 5 }, { col: 'rank', to: 100 }], sort: 'pe', cols: ['pe', 'rank'] }, MARKETS.coins);
    expect(s).toMatchObject({ sectors: ['stable'], index: [], where: [{ col: 'rank', to: 100 }], sort: 'cap', cols: ['rank'] });
  });

  it('have words of their own', () => {
    for (const id of MARKET_IDS) {
      market.set(id);
      const keys = [
        ...MARKETS[id].columns.map((c) => `mkt.col.${c}`),
        ...MARKETS[id].kinds.map((k) => `mkt.sector.${k}`),
        ...setIds(MARKETS[id]).map((s) => `mkt.set.${s}`),
        ...presetIds(MARKETS[id]).map((p) => `mkt.preset.${p}`),
        ...Object.entries(heatParts()).flatMap(([part, values]) => values.map((v) => `heat.${part}.${v}`)),
      ];
      for (const k of keys) expect(mt(k), k).not.toBe(k);
    }
    addMessages({ en: { 'x.y': 'plain', 'x.y@coins': 'own' }, zh: {} });
    market.set('coins');
    expect(mt('x.y')).toBe('own');
    market.set('funds');
    expect(mt('x.y')).toBe('plain');
    market.set('stocks');
  });

  it('have a heatmap each', () => {
    market.set('coins');
    expect(readHeat({ set: '500', color: 'gap', only: 'tech' })).toMatchObject({ set: '100', color: 'pct', group: 'none', only: '' });
    expect(heatQuery('noBitcoin')).toContain('&f=rank:2:');
    market.set('stocks');
    expect(readHeat({ set: 'noStable' }).set).toBe('500');
    expect(heatQuery('500')).toBe('sort=cap&dir=desc&offset=0&classes=one&limit=2000&index=500');
  });
});

it('shows four digits of a price of millionths', () => {
  expect(numberText('price', 0.0000081234)).toBe('0.000008123');
  expect(numberText('price', 0.0123)).toBe('0.0123');
  expect(numberText('price', 0)).toBe('0.00');
});

describe('the screens opened last', () => {
  it('are five, each once, the newest first', () => {
    for (const p of ['gainers', 'losers', 'active', 'gainers', 'gapUp', 'gapDown', 'volatile']) recentIds.add(`preset:${p}`);
    expect(recentIds.get()).toEqual(['volatile', 'gapDown', 'gapUp', 'gainers', 'active'].map((p) => `preset:${p}`));
    recentIds.clear();
    expect(recentIds.get()).toEqual([]);
  });
});
