import { describe, expect, it } from 'vitest';
import table from '../../../../server/internal/markets/technical.go?raw';
import patterns from '../../../../server/internal/stats/candles.go?raw';
import { t } from '../../core/i18n';
import { EMPTY, kindOf, presetScreen, queryOf, RANGES, readScreen } from './model';
import { CANDLES, candlesIn, gradeOf, TECHNICAL_GROUPS, TECHNICAL_IDS, TECHNICAL_PRESETS } from './technical';
import { candleNames, conditionText, fillsSoon, technicalNotice, technicalText } from './technical-view';
import type { StockReply } from './types';

describe('technical columns', () => {
  it('are those of the server, each in one part of the menus and with its words', () => {
    const server = [...table.matchAll(/"(\w+)": +func\(f \*stats/g)].map((m) => m[1]);
    expect([...server, 'candles'].sort()).toEqual([...TECHNICAL_IDS].sort());
    expect(Object.values(TECHNICAL_GROUPS).flat().sort()).toEqual([...TECHNICAL_IDS].sort());
    for (const id of TECHNICAL_IDS) for (const key of [`mkt.col.${id}`, `mkt.about.${id}`]) expect(t(key)).not.toBe(key);
    for (const id of Object.keys(TECHNICAL_PRESETS)) expect(t(`mkt.preset.${id}`)).not.toBe(`mkt.preset.${id}`);
  });

  it('are asked for by name', () => {
    expect(decodeURIComponent(queryOf({ ...EMPTY, cols: ['price', 'rsi', 'perfW'], where: [{ col: 'rsi', to: 30 }] }, { offset: 0, limit: 1 }))).toBe('sort=cap&dir=desc&offset=0&limit=1&cols=rsi,perfW&f=rsi::30');
    expect(queryOf(EMPTY, { offset: 0, limit: 1 })).not.toContain('cols');
  });

  it('survive in a saved screen', () => {
    for (const id of Object.keys(TECHNICAL_PRESETS) as Array<keyof typeof TECHNICAL_PRESETS>) expect(readScreen(JSON.parse(JSON.stringify(presetScreen(id))))).toMatchObject(presetScreen(id));
  });
});

describe('candlestick patterns', () => {
  it('have the places and codes of the server', () => {
    const list = [...patterns.matchAll(/\{(neutral \+ )?(-?\d+), "(\w+)"/g)].map((m) => [Number(m[2]) + (m[1] ? 100 : 0), m[3].replace(/_(\w)/g, (_, c: string) => c.toUpperCase())]);
    expect(CANDLES).toEqual(list);
    for (const [, id] of CANDLES) expect(t(`mkt.candle.${id}`)).not.toContain('mkt.');
  });

  it('are read out of more bits than an integer has', () => {
    const last = CANDLES.length - 1;
    expect(candlesIn(2 ** last + 1).map(([, id]) => id)).toEqual([CANDLES[0][1], CANDLES[last][1]]);
    expect(candlesIn(0)).toEqual([]);
    expect(candleNames(2 ** 3)).toBe('Doji');
  });
});

describe('words', () => {
  it('asks again soon only while figures are being worked out', () => {
    const at = (left: number | undefined, until?: number): boolean => fillsSoon({ technical: { stocks: 1, left, until } }, 1_000_000);
    expect([at(5, 1005), at(5, 1600), at(0, 1005), at(5), at(undefined, 1005), fillsSoon({}, 1_000_000)]).toEqual([true, false, false, false, false, false]);
  });
  it('stand for ranges that numbers would not explain', () => {
    expect(conditionText({ col: 'candles', from: 1, to: 99 })).toBe('Any bullish');
    expect(conditionText({ col: 'candles', from: 10, to: 10 })).toBe('Hammer');
    expect(conditionText({ col: 'candles', from: 3, to: 7 })).toBe('3 – 7');
    expect(conditionText({ col: 'rating', from: 0.5 })).toBe('Strong buy');
    expect(conditionText({ col: 'rating', from: 0.3 })).toBe('≥ 0.3');
    expect(conditionText({ col: 'atrPct', to: 1.5 })).toBe('≤ 1.5%');
    for (const [a, b] of RANGES.rating ?? []) expect(conditionText({ col: 'rating', from: a, to: b })).toMatch(/^[A-Z]/);
    expect([-0.51, -0.5, 0.1, 0.5, 0.51].map(gradeOf)).toEqual(['strongSell', 'sell', 'neutral', 'buy', 'strongBuy']);
    expect(kindOf('candles')).toBe('candles');
  });

  it('say how many stocks have values, of which day, and what is missing', () => {
    const r = (technical: StockReply['technical']): StockReply => ({ state: 'ok', rows: [], total: 3, count: 1501, asOf: 1, sources: [], technical });
    expect(technicalText(r({ stocks: 1480, day: '2026-12-22' }))).toBe('· technical values: 1,480 of 1,501, close of Dec 22');
    expect(technicalText(r({ stocks: 1480, day: '2026-12-22', live: true }))).toBe('· technical values: 1,480 of 1,501, Dec 22 so far');
    expect(technicalText(r({ stocks: 0, left: 1501 }))).toBe('· no technical values yet');
    expect(technicalText(r(undefined))).toBe('');
    expect(technicalNotice(r({ stocks: 1480, day: '2026-12-22' }))).toBe('');
    expect(technicalNotice(r({ stocks: 12, left: 1489, until: 1.8e9 }))).toContain('12 are done, 1,489 are left');
    expect(technicalNotice(r({ stocks: 12, left: 1489, next: 1.8e9 }))).toContain('has refused');
  });
});
