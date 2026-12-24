import { describe, expect, it } from 'vitest';
import { setLang } from '../../core/i18n';
import { indicatorOf, placeOfEvent } from './calendar';
import { isLonely, linesOf } from './lines';
import { axisText, cellText, changeText, nameOf, periodText, stepText, valueText } from './look';
import { changeOf, COUNTRIES, Figures, inkOf, isGroup, periodName, periodNumber, placeOf, rowsOf, sorted, stepOf, stepsOf, type IndicatorReply } from './model';
import { areasOf, wordsText } from './bank-words';
import { banksOf } from './words';
import { wrapped } from '../../ui/wrapped';
import { boxOf, linesOf as planeOf, project, ringOf, type World } from './shapes';
import { readEconomy } from './state';
import raw from './world.json?raw';

const reply = (part: Partial<IndicatorReply> = {}): IndicatorReply => ({
  id: 'gdp', topic: 'output', step: 'year', unit: 'usd', source: 'World Bank', code: 'X', link: 'https://example.org', state: 'ok', asOf: 1, first: '2020', last: '2024',
  areas: {
    US: { at: 0, v: [20, 21, 22, 23, 24] },
    DE: { at: 1, v: [4, null, 5, 5] },
    FR: { at: 0, v: [3, 3, 3, 5] },
    '1W': { at: 0, v: [100, 101, 102, 103, 104] },
  },
  ...part,
});

describe('periods', () => {
  it('are counted by year, quarter and month', () => {
    for (const [name, step] of [['2025', 'year'], ['2026-Q3', 'quarter'], ['2026-11', 'month'], ['2026-01', 'month'], ['1999-Q4', 'quarter']] as const) expect(periodName(periodNumber(name, step), step)).toBe(name);
    expect(periodNumber('2026-Q1', 'quarter') - periodNumber('2025-Q4', 'quarter')).toBe(1);
    expect(periodNumber('2026-01', 'month') - periodNumber('2025-11', 'month')).toBe(2);
  });
  it('are written in both languages', () => {
    setLang('en');
    expect(['2025', '2026-Q3', '2026-11'].map(periodText)).toEqual(['2025', 'Q3 2026', 'Nov 2026']);
    setLang('zh');
    expect(['2025', '2026-Q3', '2026-11'].map(periodText)).toEqual(['2025年', '2026年三季度', '2026年11月']);
    setLang('en');
  });
});

describe('figures', () => {
  const f = new Figures(reply());
  it('knows the value of a period, and that there is none', () => {
    expect([f.n, f.value('DE', 0), f.value('DE', 1), f.value('DE', 2), f.value('FR', 4), f.value('XX', 1)]).toEqual([5, null, 4, null, null, null]);
  });
  it('ranks countries, not groups; equal ones share a place', () => {
    expect([...f.order(3)]).toEqual([['US', 1], ['DE', 2], ['FR', 2]]);
    expect([...f.order(4)]).toEqual([['US', 1], ['DE', 2]]);
  });
  it('opens at the newest period most countries have', () => {
    expect(f.best()).toBe(4);
    const late = new Figures(reply({ areas: { US: { at: 0, v: [1, 1, 1, 1, 1] }, DE: { at: 0, v: [1, 1, 1, 1] }, FR: { at: 0, v: [1, 1, 1, 1] } } }));
    expect(late.name(late.best())).toBe('2023');
    expect(new Figures(reply({ areas: {}, first: undefined, last: undefined })).best()).toBe(0);
  });
  it('finds the value before across a gap, but not one from long ago', () => {
    expect(f.before('DE', 3)).toEqual({ i: 1, v: 4 });
    expect(f.before('US', 0)).toBeNull();
    const old = new Figures(reply({ areas: { US: { at: 0, v: [1, null, null, null, 2] } } }));
    expect(old.before('US', 4)).toBeNull();
  });
  it('orders the table with the world first, the unions behind the countries and what is missing last', () => {
    const rows = rowsOf(f, 3, (c) => c, () => true);
    expect(sorted(rows, 'value', false).map((r) => r.code)).toEqual(['1W', 'US', 'DE', 'FR']);
    expect(sorted(rows, 'name', true).map((r) => r.code)).toEqual(['1W', 'DE', 'FR', 'US']);
    expect(sorted(rows, 'change', false).map((r) => r.code)).toEqual(['1W', 'FR', 'DE', 'US']);
    const eu = { ...rows[0], code: 'EU', name: 'EU', value: 1e15 };
    expect(sorted([eu, ...rows], 'value', false).map((r) => r.code)).toEqual(['1W', 'US', 'DE', 'FR', 'EU']);
    expect(rowsOf(f, 4, (c) => c, (c) => !isGroup(c)).map((r) => r.code)).toEqual(['US', 'DE']);
  });
  it('changes in percent for amounts and in points for shares', () => {
    expect(changeOf('usd', 110, 100)).toBeCloseTo(10);
    expect(changeOf('percent', 2.5, 3)).toBe(-0.5);
    expect(changeOf('usd', 5, -1)).toBeNull();
    expect(changeOf('usd', 5, null)).toBeNull();
    expect([changeText('usd', -10), changeText('percent', 0.5), changeText('years', 0.12), changeText('gdp', null)]).toEqual(['−10.0%', '+0.50 pp', '+0.12', '—']);
  });
  it('keeps the place in time when the next indicator has other steps', () => {
    const months = new Figures(reply({ step: 'month', first: '2020-01', last: '2024-12', areas: { US: { at: 0, v: new Array(60).fill(1) } } }));
    expect(months.name(placeOf(months, '2022'))).toBe('2022-12');
    expect(f.name(placeOf(f, '2022-05'))).toBe('2022');
    expect(f.name(placeOf(f, '2023-Q2'))).toBe('2023');
    expect([placeOf(f, ''), placeOf(f, '1950'), placeOf(f, '2030')]).toEqual([4, 0, 4]);
  });
});

describe('steps of the colours', () => {
  it('cut the countries into parts at round numbers', () => {
    const s = stepsOf(Array.from({ length: 700 }, (_, i) => (i + 1) * 1e9), false);
    expect(s.breaks).toEqual([1e11, 2e11, 3e11, 4e11, 5e11, 6e11]);
    expect([stepOf(s, 1), stepOf(s, 1e11), stepOf(s, 9e12)]).toEqual([0, 1, 6]);
    expect([0, 3, 6].map((i) => inkOf(s, i))).toEqual(['--ec-s1', '--ec-s4', '--ec-s7']);
  });
  it('are the same on both sides of zero where the sign matters', () => {
    const s = stepsOf(Array.from({ length: 100 }, (_, i) => i / 10 - 3), true);
    expect(s.breaks.map((b) => -b).reverse().map((b) => b + 0)).toEqual(s.breaks);
    expect(s.breaks).toContain(0);
    expect([inkOf(s, stepOf(s, -0.1)), inkOf(s, stepOf(s, 0))]).toEqual(['--ec-d3', '--ec-d4']);
  });
  it('do without a break that is there twice, and without values', () => {
    expect(stepsOf([1, 1, 1, 1], false).breaks).toEqual([1]);
    expect(stepsOf([], false).breaks).toEqual([]);
    expect(inkOf({ breaks: [1], signed: false }, 0)).toBe('--ec-s1');
    expect(inkOf({ breaks: [1], signed: false }, 1)).toBe('--ec-s7');
  });
  it('are written with their unit', () => {
    expect([0, 1, 2].map((i) => stepText('usd', [1.5e9, 2e12], i))).toEqual(['< 1.5B', '1.5B – 2T', '≥ 2T']);
    expect([0, 1].map((i) => stepText('percent', [-2], i))).toEqual(['< −2%', '≥ −2%']);
  });
});

it('writes values with what is counted', () => {
  expect([valueText('usd', 29184890000000), valueText('usd', 84534.04), valueText('percent', -1.234), valueText('gdp', 36.94), valueText('people', 1.45e9), valueText('intl', 5e12), valueText('years', null)]).toEqual(['29.18T USD', '84,534 USD', '−1.23%', '36.9%', '1.45B', '5.00T int. $', '—']);
  expect(cellText('usd', 5e9)).toBe('5.00B');
  expect([axisText('usd', 2e12), axisText('people', 1.5e8), axisText('percent', 2.5), axisText('usd', 5000), axisText('usd', 0)]).toEqual(['2T', '150M', '2.5%', '5000', '0']);
});

describe('countries over time', () => {
  const f = new Figures(reply());
  const picks = ['US', 'DE', 'JP'].map((id, slot) => ({ id, slot }));
  it('ends with the newest value and names who has none', () => {
    const l = linesOf(f, { picks, years: 0, scale: 'normal' });
    expect([l.from, l.n, l.missing]).toEqual([0, 5, ['JP']]);
    expect(l.lines[1].y).toEqual([null, 4, null, 5, 5]);
    expect(isLonely(l.lines[1].y)).toBe(true);
  });
  it('measures each against its own start', () => {
    const l = linesOf(f, { picks, years: 0, scale: 'indexed' });
    expect(l.lines.map((x) => x.y.at(-1))).toEqual([120, 125]);
    const below = new Figures(reply({ areas: { US: { at: 0, v: [-1, 2, 3, 4, 5] } } }));
    expect(linesOf(below, { picks, years: 0, scale: 'indexed' })).toMatchObject({ lines: [], missing: ['US', 'DE', 'JP'] });
  });
  it('is empty without countries', () => expect(linesOf(f, { picks: [], years: 10, scale: 'normal' }).n).toBe(0));
});

describe('what is stored', () => {
  it('is read with care', () => {
    expect(readEconomy(undefined)).toMatchObject({ view: 'map', id: 'gdp', region: '', code: 'US', years: 25, picks: [{ id: 'US', slot: 0 }, { id: 'CN' }, { id: 'DE' }, { id: 'JP' }, { id: 'IN', slot: 4 }] });
    const odd = readEconomy({ view: 'x', id: '../a', region: 'mars', code: '<b>', years: 3, scale: 1, sort: 'no', picks: [{ id: 'FR', slot: 2 }, { id: 'FR', slot: 3 }, { id: 'IT', slot: 2 }, { id: 'nope' }, null, { id: '1W', slot: 99 }] });
    expect(odd).toMatchObject({ view: 'map', id: 'gdp', region: '', code: 'US', years: 25, scale: 'normal', sort: { by: 'value', up: false } });
    expect(odd.picks).toEqual([{ id: 'FR', slot: 2 }, { id: 'IT', slot: 0 }, { id: '1W', slot: 1 }]);
    expect(readEconomy({ picks: [] }).picks).toEqual([]);
  });
});

describe('the map', () => {
  const world = JSON.parse(raw) as World;
  it('has a name for every shape, and every ring is closed', () => {
    const lines = planeOf(world);
    for (const [code, , rings] of world.areas) {
      expect(nameOf(code), code).not.toMatch(/^ec\.|^[A-Z]{2}$/);
      expect(rings.length, code).toBeGreaterThan(0);
      for (const ring of rings) {
        const ends = ring.map((ref) => (ref < 0 ? [...lines[~ref]].reverse() : lines[ref]));
        ends.forEach((l, i) => expect(l.at(-1), code).toEqual(ends[(i + 1) % ends.length][0]));
        expect(ringOf(lines, ring).length, code).toBeGreaterThan(2);
      }
    }
  });
  it('and the list of countries know each other', () => {
    const drawn = new Set(world.areas.map(([code]) => code));
    // Too small for this scale of the source, or not a place of its own there
    const missing = COUNTRIES.filter((c) => !drawn.has(c));
    expect(missing.length, missing.join()).toBeLessThan(8);
    expect(COUNTRIES.filter((c) => /^ec\.|^[A-Z]{2}$/.test(nameOf(c)))).toEqual([]);
  });
  it('projects without turning the world', () => {
    const [x, y] = project(180, 0);
    expect([x, Math.abs(y)]).toEqual([expect.closeTo(2.7066, 3), 0]);
    expect(project(0, 90)[1]).toBeCloseTo(-1.3173, 3);
    expect(boxOf([[1, 5], [-2, 3]])).toEqual([-2, 3, 1, 5]);
  });
});

it('finds the indicator of a row of the calendar', () => {
  const of = (name: string, topic: string): string | undefined => indicatorOf({ name, topic: topic as never });
  expect([of('CPI同比', 'prices'), of('核心CPI环比', 'prices'), of('失业率', 'jobs'), of('GDP季度同比', 'growth'), of('FOMC利率决策(上限)', 'rates'), of('就业参与率', 'jobs'), of('新屋开工', 'housing')]).toEqual(['inflation-m', 'inflation-m', 'unemployment-m', 'growth-q', 'policy', 'participation', undefined]);
  expect([placeOfEvent('EU'), placeOfEvent('US')]).toEqual(['EA', 'US']);
});

describe('the words central banks ask for', () => {
  const f = new Figures(reply({ source: 'Central banks', areas: { US: { at: 0, v: [1], from: 'Federal Reserve Bank of New York' }, DE: { at: 0, v: [2], from: 'European Central Bank' }, FR: { at: 0, v: [2], from: 'European Central Bank' }, CZ: { at: 0, v: [3], from: 'Czech National Bank' }, CN: { at: 0, v: [3] } } }));
  it('are those of the banks whose figures are there, each once', () => {
    expect(areasOf(banksOf(f))).toEqual(['US', 'EA', 'CZ']);
    expect(wordsText(banksOf(f, ['DE', 'FR', 'CN']))).toBe('Source: European Central Bank.');
    expect(wordsText(['US'])).toContain('newyorkfed.org');
    expect([wordsText(banksOf(f, ['CN'])), wordsText(['World Bank', 'CN'])]).toEqual(['', '']);
  });
  it('are broken into lines in a picture, and none is lost', () => {
    const g = { measureText: (s: string) => ({ width: s.length }) } as unknown as CanvasRenderingContext2D;
    const lines = wrapped(g, wordsText(['US', 'JP']), 60);
    expect([Math.max(...lines.map((l) => l.length)) <= 60, lines.join(' ')]).toEqual([true, wordsText(['US', 'JP'])]);
    expect(wrapped(g, '甲，乙。丙', 2)).toEqual(['甲，', '乙。', '丙']);
  });
});
