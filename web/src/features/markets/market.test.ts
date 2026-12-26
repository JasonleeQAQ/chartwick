import { beforeEach, describe, expect, it } from 'vitest';
import { isFundamental } from './fundamental';
import { addMessages, setLang } from '../../core/i18n';
import { hasChart, isCoinNumber } from './coins';
import { groupName, numberText, rowCode, sectorName } from './format';
import { isPoolNumber, poolOf, poolPage } from './pools';
import { market, marketIds, MARKETS, mt } from './market';
import { presetIds, presetScreen, readScreen, setIds } from './model';
import { coversText, offers, type Offer } from './offers';
import './abroad-messages';
import './movers-messages';
import './pairs-messages';
import './page-messages';
import { floors, heatParts, heatQuery, readHeat, recentIds } from './state';
import { isTechnical } from './technical';
import './technical-messages';

const offer = (id: string, more: Partial<Offer> = {}): Offer => ({ market: id, count: 1200, source: 'made up', date: '2026-01-31', indices: [], industries: ['Banks', 'Made-up Machines', 'constructor'], sectors: true, ...more });
const three = [offer('hk', { covers: 'the largest', coversZh: '最大的' }), offer('cn'), offer('jp', { indices: [{ id: 'first', name: 'First Index' }] })];
beforeEach(() => offers.set(three));

describe('the markets', () => {
  it('shows the rank of a coin as a plain number', () => expect(numberText('rank', 7)).toBe('7'));

  it('have only columns of their own in their sets, screens and conditions', () => {
    for (const id of marketIds()) {
      const m = MARKETS[id];
      for (const set of setIds(m)) expect(m.sets[set]?.filter((c) => !m.columns.includes(c)), `${id} ${set}`).toEqual([]);
      for (const p of presetIds(m)) {
        const s = presetScreen(p, m);
        expect(readScreen(JSON.parse(JSON.stringify(s)), m), `${id} ${p}`).toEqual({ ...s, where: s.where.map((w) => ({ from: undefined, to: undefined, ...w })) });
        expect(m.sets[m.presets[p]?.cols ?? 'overview'], `${id} ${p}`).toBeDefined();
      }
    }
    expect(MARKETS.stocks.numbers.some(isCoinNumber)).toBe(false);
    expect([MARKETS.stocks, MARKETS.funds, MARKETS.coins, MARKETS.pairs].some((m) => m.numbers.some(isPoolNumber))).toBe(false);
    expect([MARKETS.coins, MARKETS.pools].some((m) => m.numbers.some(isTechnical))).toBe(false);
    expect(MARKETS.funds.numbers).toContain('perfYtd');
  });

  it('read what another market stored without its columns', () => {
    const s = readScreen({ sectors: ['tech', 'stable'], index: ['500'], where: [{ col: 'pe', to: 5 }, { col: 'rank', to: 100 }], sort: 'pe', cols: ['pe', 'rank'] }, MARKETS.coins);
    expect(s).toMatchObject({ sectors: ['stable'], index: [], where: [{ col: 'rank', to: 100 }], sort: 'cap', cols: ['rank'] });
  });

  it('keep what pairs are priced in and where they are traded', () => {
    const s = readScreen({ sectors: ['perp', 'tech'], venues: ['Bybit', 'NYSE'], industries: ['TRY', 'Copper'], where: [{ col: 'liquidity', from: 1 }], sort: 'liquidity' }, MARKETS.pairs);
    expect(s).toMatchObject({ sectors: ['perp'], venues: ['Bybit'], industries: ['TRY'], where: [], sort: 'turnover', cols: MARKETS.pairs.empty.cols });
    expect(readScreen({ industries: ['TRY'] }, MARKETS.coins).industries).toEqual([]);
  });

  it('without a heatmap have the choices of the coins there', () => {
    market.set('coins');
    const want = [heatParts(), floors()];
    market.set('pools');
    expect([heatParts(), floors()]).toEqual(want);
    expect(sectorName('other')).toBe('Other network');
    market.set('pairs');
    expect(groupName({ id: 'TRY' })).toBe('TRY');
    market.set('stocks');
  });

  it('have words of their own', () => {
    for (const id of marketIds()) {
      market.set(id);
      const keys = [
        ...MARKETS[id].columns.filter((c) => !isFundamental(c)).map((c) => `mkt.col.${c}`),
        ...MARKETS[id].kinds.map((k) => `mkt.sector.${k}`),
        ...setIds(MARKETS[id]).map((s) => `mkt.set.${s}`),
        ...MARKETS[id].venues.map((v) => `mkt.venue.${v}`),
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
    expect(heatQuery({ ...readHeat({}), set: 'noBitcoin' })).toContain('&f=rank:2:');
    expect(heatQuery({ ...readHeat({}), set: 'defi' })).toContain('&limit=2000&index=defi');
    market.set('stocks');
    expect(readHeat({ set: 'noStable' }).set).toBe('500');
    expect(heatQuery(readHeat({}))).toBe('sort=cap&dir=desc&offset=0&classes=one&limit=2000&index=500');
    expect(heatQuery(readHeat({ size: 'turnoverM', color: 'perfM' }))).toMatch(/&cols=turnoverM,perfM$/);
    expect(readHeat({ size: 'equal' })).toMatchObject({ size: 'cap', layout: 'equal' });
  });
});

it('shows four digits of a price of millionths', () => {
  expect(numberText('price', 0.0000081234)).toBe('0.000008123');
  expect(numberText('price', 0.0123)).toBe('0.0123');
  expect(numberText('price', 0)).toBe('0.00');
});

it('names sectors, industries and what is of none', () => {
  expect(['tech', 'Copper', 'other'].map((id) => groupName({ id }))).toEqual(['Technology', 'Copper', 'Not classified']);
});

describe('the screens opened last', () => {
  it('are five, each once, the newest first', () => {
    for (const p of ['gainers', 'losers', 'active', 'gainers', 'gapUp', 'gapDown', 'volatile']) recentIds.add(`preset:${p}`);
    expect(recentIds.get()).toEqual(['volatile', 'gapDown', 'gapUp', 'gainers', 'active'].map((p) => `preset:${p}`));
    recentIds.clear();
    expect(recentIds.get()).toEqual([]);
  });
});

describe('pairs and pools', () => {
  it('are called as people write them', () => {
    expect(rowCode({ symbol: 'BYBIT:BTCUSDT.P', code: 'BTCUSDT', quote: 'USDT' })).toBe('BTC/USDT');
    expect(rowCode({ symbol: 'MEXC:ODD', code: 'ODD' })).toBe('ODD');
    expect(rowCode({ symbol: 'US:AAPL' })).toBe('AAPL');
  });

  it('lead to their page, and only pairs to a chart', () => {
    const symbol = 'POOL:ton:EQCGScrZe1xbyWqWDvdI6mzP-GAcAWFv6ZXuaJOuSqemxku4';
    expect([symbol, 'COIN:tether', 'BYBIT:BTCUSDT.P'].map(hasChart)).toEqual([false, false, true]);
    expect(poolOf(symbol)).toEqual({ network: 'ton', address: 'EQCGScrZe1xbyWqWDvdI6mzP-GAcAWFv6ZXuaJOuSqemxku4' });
    expect(poolPage('POOL:sui-network:0x1/../a')).toBe('https://www.geckoterminal.com/sui-network/pools/0x1%2F..%2Fa');
    expect(poolPage('BTCUSDT')).toBeUndefined();
  });
});

describe('the stocks of other countries', () => {
  it('have what their source has, and industries of their own', () => {
    market.set('jp');
    expect(MARKETS.jp.columns).not.toContain('pe');
    expect(MARKETS.jp.sets.overview).toEqual(['price', 'pct', 'volume', 'cap', 'sector', 'industry']);
    expect(MARKETS.cn.columns).toContain('pctY');
    expect(MARKETS.hk.columns).not.toContain('pctY');
    expect(readScreen({ industries: ['Banks', 'Copper'], where: [{ col: 'pct20', from: 0 }, { col: 'beta', to: 1 }, { col: 'rsi', to: 30 }], index: ['500'] }, MARKETS.hk)).toMatchObject({ industries: ['Banks'], where: [{ col: 'pct20' }, { col: 'rsi' }], index: [] });
    expect(readScreen({ index: ['first', '500'] }, MARKETS.jp).index).toEqual(['first']);
    expect(floors()[0]).toBe(0);
    market.set('stocks');
  });

  it('name the place and its money', () => {
    market.set('hk');
    expect(mt('mkt.all', { n: '600' })).toBe('600 large stocks of Hong Kong');
    expect(mt('mkt.col.cap')).toBe('Market cap HK$');
    expect(rowCode({ symbol: 'HKEX:00700' })).toBe('00700');
    market.set('stocks');
    expect(mt('mkt.col.cap')).toBe('Market cap $');
  });

  it('ask only for columns their table has', () => {
    for (const id of ['hk', 'cn', 'jp'] as const) {
      for (const p of presetIds(MARKETS[id])) {
        const s = presetScreen(p, MARKETS[id]);
        expect([...s.cols, s.sort, ...s.where.map((w) => w.col)].filter((c) => !['sector', 'industry'].includes(c) && !(MARKETS[id].numbers as readonly string[]).includes(c)), `${id} ${p}`).toEqual([]);
      }
    }
  });
});

describe('the lists of the server', () => {
  it('decide which markets are offered', () => {
    expect(marketIds()).toEqual(['stocks', 'hk', 'cn', 'jp', 'funds', 'coins', 'pairs', 'pools']);
    offers.set([offer('jp'), offer('moon')]);
    expect(marketIds()).toEqual(['stocks', 'jp', 'funds', 'coins', 'pairs', 'pools']);
    offers.set([]);
    expect(marketIds()).toEqual(['stocks', 'funds', 'coins', 'pairs', 'pools']);
  });

  it('give the indices to choose from, in the heatmap too', () => {
    market.set('jp');
    expect(heatParts().set).toEqual(['300', '100', 'first', 'all', 'screen']);
    expect([mt('heat.set.first'), mt('mkt.index.first')]).toEqual(['First Index', 'First Index']);
    expect(heatQuery(readHeat({ set: 'first' }))).toBe('sort=cap&dir=desc&offset=0&classes=one&limit=2000&index=first');
    expect(readHeat({ set: '500' }).set).toBe('300');
    offers.set([offer('jp')]);
    expect(heatParts().set).toEqual(['300', '100', 'all', 'screen']);
    expect(readHeat({ set: 'first' }).set).toBe('300');
    market.set('stocks');
  });

  it('may have names of industries that nobody knew, and need not have any', () => {
    market.set('hk');
    setLang('zh');
    expect(['Banks', 'Made-up Machines', 'constructor'].map((id) => groupName({ id }))).toEqual(['银行', 'Made-up Machines', 'constructor']);
    setLang('en');
    offers.set([offer('hk', { industries: [], sectors: false })]);
    expect([MARKETS.hk.kinds, MARKETS.hk.columns.filter((c) => c === 'sector' || c === 'industry'), MARKETS.hk.sets.overview]).toEqual([[], [], ['price', 'pct', 'volume', 'relVolume', 'cap', 'pe', 'yield']]);
    market.set('stocks');
  });

  it('say which shares they are', () => {
    expect(coversText()).toBe('Hong Kong: the largest; Shanghai and Shenzhen: 1,200 stocks; Tokyo: 1,200 stocks');
    setLang('zh');
    expect(coversText()).toBe('香港：最大的；沪深：1,200 只股票；东京：1,200 只股票');
    setLang('en');
  });
});
