// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { setLang } from '../../core/i18n';
import type { EconomicEvent } from './api';
import { aboutFigure, officeOf } from './about';
import { inOrder } from './announced';
import { comingOf, filedText, habitOf, pastOf } from './companies';
import { asBars, points } from './detail';
import { yieldOf } from './dividends';
import { passes } from './economic';
import { againstForecast, countryName, periodText, shortFigure, valueText } from './figures';
import { ratingName, sorted, upsideOf } from './forecasts';
import { changeSince, isShell, ranked } from './listings';
import { countriesOf, economicMark, join } from './marks';
import { englishName } from './names';
import { counted, redraw } from './parts';
import { EMPTY, readView } from './state';
import { addDays, dateAt, dateText, mondayOf, startOf, weekText } from './week';

const event = (part: Partial<EconomicEvent> = {}): EconomicEvent => ({ id: '1', at: 1_797_000_000, country: 'US', title: '', name: 'CPI同比', level: 3, topic: 'prices', unit: '%', ...part });

afterEach(() => {
  setLang('en');
  vi.useRealTimers();
});

describe('what a list has', () => {
  it('is said with its unit, also of a single one', () => {
    const from = { source: 'Eastmoney', time: '09:20' };
    expect(counted('cal.count', 5, from)).toBe('5 dividends · Eastmoney · 09:20');
    expect(counted('cal.count', 1, from)).toBe('1 dividend · Eastmoney · 09:20');
    expect(counted('cal.from', 0, from)).toBe('0 figures · Eastmoney · 09:20');
    expect(counted('cal.companies', 1, { source: '09:20' })).toBe('1 company · 09:20');
    setLang('zh');
    expect(counted('cal.count', 5, from)).toBe('5 笔股息 · Eastmoney · 09:20');
  });
});

describe('when results were filed', () => {
  it('is told in the time of New York, in winter and in summer', () => {
    const at = (iso: string) => filedText(Date.parse(iso) / 1000);
    expect(at('2026-11-02T21:30:23Z')).toEqual({ time: '16:30', when: 'after' });
    expect(at('2026-07-14T10:30:38Z')).toEqual({ time: '06:30', when: 'before' });
    expect(at('2026-07-14T13:30:00Z')).toEqual({ time: '09:30', when: 'during' });
    expect(at('2026-07-14T20:00:00Z').when).toBe('after');
  });
});

describe('names', () => {
  it('takes a name apart', () => {
    expect(englishName('核心CPI同比')).toBe('Core CPI YoY');
    expect(englishName('季调后出口环比')).toBe('Exports (SA) MoM');
    expect(englishName('三个月不包括红利的平均工资同比')).toBe('3-month average earnings ex bonuses YoY');
    expect(englishName('实际零售销售同比')).toBe('Real retail sales YoY');
    expect(englishName('核心PCE物价指数环比')).toBe('Core PCE price index MoM');
    expect(englishName('Ivey PMI')).toBe('Ivey PMI');
    expect(englishName('稀土出口配额')).toBeNull();
  });
});

describe('figures', () => {
  it('counts in the language of the page', () => {
    setLang('en');
    expect(valueText('19.5', '万人')).toBe('195K');
    expect(valueText('-620', '亿美元')).toBe('-62B');
    expect(valueText('3.1', '%')).toBe('3.1%');
    expect(valueText('50.2', '')).toBe('50.2');
    expect(valueText('231K', '')).toBe('231K');
    expect(valueText(undefined, '%')).toBe('');
    setLang('zh');
    expect(valueText('19.5', '万人')).toBe('19.5万人');
  });
  it('rounds to what counts', () => {
    expect([999, 1_190_000, 124_500, 0, -7_660_000_000].map(shortFigure)).toEqual(['999', '1.19M', '125K', '0', '-7.66B']);
  });
  it('names the period', () => {
    setLang('en');
    expect(periodText({ of: '2026-11-01', period: 'month' })).toBe('Nov 2026');
    expect(periodText({ of: '2026-07-01', period: 'quarter' })).toBe('Q3 2026');
    expect(periodText({ of: '2026-12-19', period: 'week' })).toBe('week to Dec 19');
    expect(periodText({})).toBe('');
    setLang('zh');
    expect(periodText({ of: '2026-07-01', period: 'quarter' })).toBe('2026年三季度');
  });
  it('compares with the forecast only when both are numbers', () => {
    expect(againstForecast({ actual: '3.1', forecast: '3' })).toBe(1);
    expect(againstForecast({ actual: '3', forecast: '3.0' })).toBe(0);
    expect(againstForecast({ actual: '-2', forecast: '1' })).toBe(-1);
    expect(againstForecast({ actual: '3.1' })).toBeNull();
    expect(againstForecast({ actual: 'n/a', forecast: '1' })).toBeNull();
  });
  it('knows countries and the euro area', () => {
    setLang('en');
    expect(countryName('EU')).toBe('Euro area');
    expect(countryName('JP')).toBe('Japan');
    expect(countryName('')).toBe('Other');
  });
  it('explains the main ones and says who publishes them', () => {
    setLang('en');
    expect(aboutFigure({ name: '核心CPI同比' })).toContain('households pay');
    expect(aboutFigure({ name: '稀土出口配额' })).not.toContain('households');
    expect(officeOf({ name: '核心CPI同比', country: 'US' })).toBe('Bureau of Labor Statistics');
    expect(officeOf({ name: '核心CPI同比', country: 'SE' })).toBe('');
    // Not what the words in them would say
    expect(aboutFigure({ name: '芝加哥联储全国活动指数' })).toContain('85 monthly figures');
    expect(aboutFigure({ name: 'GDP平减指数年化季环比' })).toContain('prices of everything');
    expect(aboutFigure({ name: '零售库存环比' })).toContain('waiting to be sold');
    expect(aboutFigure({ name: '劳动力参与率' })).toContain('working age');
    expect(officeOf({ name: '消费者信心指数', country: 'EU' })).toBe('European Commission');
    expect(officeOf({ name: 'ZEW经济景气指数', country: 'EU' })).toBe('ZEW');
  });
});

describe('weeks', () => {
  it('begin on Monday', () => {
    expect(mondayOf('2026-12-20')).toBe('2026-12-14');
    expect(mondayOf('2026-12-14')).toBe('2026-12-14');
    expect(addDays('2026-12-30', 3)).toBe('2027-01-02');
  });
  it('are named without what repeats', () => {
    setLang('en');
    expect(weekText('2026-12-14')).toBe('Dec 14 – 20, 2026');
    expect(weekText('2026-12-28')).toBe('Dec 28, 2026 – Jan 3, 2027');
    setLang('zh');
    expect(weekText('2026-12-28')).toBe('2026年12月28日 – 2027年1月3日');
  });
  it('go by the zone', () => {
    const at = startOf('2026-12-14', 'America/New_York');
    expect(new Date(at * 1000).toISOString()).toBe('2026-12-14T05:00:00.000Z');
    expect(dateAt(at, 'America/New_York')).toBe('2026-12-14');
    expect(dateAt(at, 'America/Los_Angeles')).toBe('2026-12-13');
    expect(dateText('2025-12-14', 2026)).toBe('Dec 14, 2025');
    expect(dateText('soon')).toBe('');
  });
});

describe('what is stored', () => {
  it('may be anything', () => {
    expect(readView(null)).toEqual(EMPTY);
    expect(readView({ level: 9, countries: ['US', 4, 'x'], topics: ['jobs', 'gone'], zone: 'Mars/One', cap: 5, mine: 'yes' })).toEqual({ ...EMPTY, countries: ['US'], topics: ['jobs'] });
  });
  it('filters', () => {
    expect(passes(event(), EMPTY)).toBe(true);
    expect(passes(event({ level: 1 }), EMPTY)).toBe(false);
    expect(passes(event(), { ...EMPTY, countries: ['EU'] })).toBe(false);
    expect(passes(event(), { ...EMPTY, topics: ['jobs'] })).toBe(false);
  });
});

describe('history', () => {
  it('has one point for each period, the last word on it', () => {
    const values = [
      { at: 3, of: '2026-10-01', actual: '2.9', stage: 'final' as const },
      { at: 1, of: '2026-10-01', actual: '2.8', stage: 'first' as const },
      { at: 2, of: '2026-09-01', actual: '3' },
      { at: 4, of: '2026-11-01', actual: 'n/a' },
    ];
    expect(points(values).map((v) => v.actual)).toEqual(['3', '2.9']);
  });
  it('is bars where zero means something', () => {
    expect(asBars([0.1, -0.2, 0.3])).toBe(true);
    expect(asBars([48, 50, 52])).toBe(false);
    expect(asBars([100, 200])).toBe(true);
  });
});

describe('companies', () => {
  const list = [
    { symbol: 'US:B', asOf: 1, next: { date: '2027-01-29' }, reports: [{ kind: 'earnings' as const, date: '2026-10-29' }, { kind: 'earnings' as const, date: '2027-01-29', expected: true }] },
    { symbol: 'US:A', asOf: 1, next: { date: '2026-12-01' }, reports: [{ kind: 'earnings' as const, date: '2026-11-02' }, { kind: 'earnings' as const, date: '2024-11-02' }] },
  ];
  it('to come: without dates that went by', () => expect(comingOf(list, '2026-12-16').map((c) => c.symbol)).toEqual(['US:B']));
  it('past: the newest first, none that is only expected', () => expect(pastOf(list, 'reports', '2026-12-16', '2025-12-16').map((e) => e.date)).toEqual(['2026-11-02', '2026-10-29']));
});

describe('the hours of the last reports', () => {
  const at = (date: string, time: string) => ({ kind: 'earnings' as const, date, filedAt: Date.parse(`${date}T${time}Z`) / 1000 });
  it('are told only when they were always the same', () => {
    const late = [at('2026-10-29', '20:31:00'), at('2026-07-30', '20:05:00'), at('2026-04-30', '20:32:00')];
    expect(habitOf(late)).toEqual({ when: 'after', times: ['16:31', '16:05', '16:32'] });
    expect(habitOf([...late, at('2026-01-29', '12:00:00')])).toBeNull();
    // Longer ago than the last four counts no more.
    expect(habitOf([...late, at('2026-01-29', '21:30:00'), at('2025-10-29', '12:00:00')])?.when).toBe('after');
    expect(habitOf(late.slice(0, 1))).toBeNull();
    expect(habitOf([{ kind: 'earnings', date: '2026-10-29' }])).toBeNull();
    expect(habitOf(undefined)).toBeNull();
  });
});

describe('announced splits, listings, forecasts', () => {
  it('the next split first, those that were behind them', () => {
    const split = (symbol: string, date: string) => ({ symbol, date, name: '', notice: '', link: '' });
    expect(inOrder([split('A', '2026-12-01'), split('B', '2027-01-04'), split('C', '2026-12-16'), split('D', '2026-12-10')], '2026-12-16').map((x) => x.symbol)).toEqual(['C', 'B', 'D', 'A']);
  });
  it('a share against the price it was sold at', () => {
    expect(changeSince(20, 25)).toBeCloseTo(25);
    expect(changeSince(undefined, 25)).toBeNull();
    expect(changeSince(20, undefined)).toBeNull();
    expect([isShell({ symbol: 'A', name: '', date: '', kind: 'unit' }), isShell({ symbol: 'A', name: '', date: '', shell: true }), isShell({ symbol: 'A', name: '', date: '', kind: 'receipt' })]).toEqual([true, true, false]);
  });
  it('the largest first, those without a figure last', () => {
    const of = (symbol: string, price?: number, first?: number, shares?: number) => ({ symbol, name: '', date: '', price, first, shares });
    const list = [of('A'), of('B', 10, -5, 100), of('C', 20, 30, 10)];
    const by = (sort: 'date' | 'first' | 'since' | 'raised') => ranked(list, sort, (x) => ({ B: 30, C: 21 })[x.symbol]).map((x) => x.symbol).join('');
    expect([by('date'), by('first'), by('since'), by('raised')]).toEqual(['ABC', 'CBA', 'BCA', 'BCA']);
  });
  it('compares a target only with a price in the same money', () => {
    const now = { date: '2026-12-17', low: 80, mean: 120, high: 150, rating: 4 };
    expect(upsideOf({ price: 100, now })).toBeCloseTo(20);
    expect(upsideOf({ price: 100, now: { ...now, currency: 'KRW' } })).toBeNull();
    expect(upsideOf({ now })).toBeNull();
    const of = (symbol: string, price: number | undefined, rating: number | undefined) => ({ symbol, name: '', price, now: { ...now, rating } });
    const list = [of('A', 110, 3), of('B', undefined, 5), of('C', 100, undefined)];
    expect(sorted(list, 'upside').map((x) => x.symbol)).toEqual(['C', 'A', 'B']);
    expect(sorted(list, 'rating').map((x) => x.symbol)).toEqual(['B', 'A', 'C']);
    expect(sorted(list, 'symbol').map((x) => x.symbol)).toEqual(['A', 'B', 'C']);
  });
  it('names a rating', () => expect([5, 4.06, 3, 2, 1].map(ratingName)).toEqual(['strongBuy', 'buy', 'hold', 'sell', 'strongSell']));
});

describe('dividends', () => {
  it('a year of them against the price', () => {
    expect(yieldOf({ amount: 0.26, yearly: 4, price: 104 })).toBeCloseTo(1);
    expect(yieldOf({ amount: 15, yearly: 4, price: 100, special: true })).toBeNull();
    expect(yieldOf({ amount: 1, price: 100 })).toBeNull();
  });
});

describe('marks', () => {
  it('are about the countries of the symbol', () => {
    expect(countriesOf('FX:EURUSD')).toEqual(['EU', 'US']);
    expect(countriesOf('US:AAPL', 'USD')).toEqual(['US']);
    expect(countriesOf('HKEX:00700', 'HKD')).toEqual(['CN']);
    expect(countriesOf('BINANCE:BTCUSDT')).toEqual(['US']);
    expect(countriesOf('US:GOOGLE')).toEqual(['US']);
  });
  it('one for figures of the same minute; those of a week become one', () => {
    vi.useFakeTimers({ now: 1_797_000_000_000 - 1000 });
    const one = economicMark([event({ actual: undefined, forecast: '3' })]);
    expect(one).toMatchObject({ id: 'economic:1797000000', title: 'United States · CPI YoY', expected: true });
    expect(one.rows[1]).toEqual({ label: 'CPI YoY', text: '— / 3% / —' });
    const two = join('economic', [economicMark([event({ at: 1_797_086_400 })]), one]);
    expect(two.at).toBe(1_797_000_000);
    expect(two.title).toBe('United States · 2 figures');
    expect(two.rows).toHaveLength(3);
  });
  it('a headline goes only where the web is', () => {
    const news = join('news', [{ data: [{ title: 'a', url: 'javascript:alert(1)', time: 5, source: 'x' }] }, { data: [{ title: 'b', url: 'https://example.com/b', time: 9, source: 'x' }] }] as never);
    expect(news.rows.map((r) => [r.text, r.url])).toEqual([['b', 'https://example.com/b'], ['a', undefined]]);
  });
});

describe('a list drawn anew', () => {
  const row = (id: string, text: string): HTMLElement => {
    const el = document.createElement('div');
    el.dataset.id = id;
    el.textContent = text;
    return el;
  };
  it('keeps the rows that look the same', () => {
    const place = document.createElement('div');
    const head = document.createElement('div');
    head.textContent = 'Monday';
    redraw(place, [head, row('a', '1'), row('b', '2')]);
    const [h0, a, b] = Array.from(place.children);
    redraw(place, [head.cloneNode(true), false, row('a', '1'), row('b', '3')]);
    expect(place.children[0]).toBe(h0);
    expect(place.children[1]).toBe(a);
    expect(place.children[2]).not.toBe(b);
    expect(place.textContent).toBe('Monday13');
  });
});
