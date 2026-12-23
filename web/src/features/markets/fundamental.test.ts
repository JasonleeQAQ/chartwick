import { describe, expect, it } from 'vitest';
import table from '../../../../server/internal/markets/fundamental.go?raw';
import { t } from '../../core/i18n';
import { cellText, isSigned, numberText } from './format';
import { FUNDAMENTAL, FUNDAMENTAL_GROUPS, FUNDAMENTAL_IDS, FUNDAMENTAL_PRESETS, FUNDAMENTAL_RANGES, FUNDAMENTAL_SETS, familyOf, inDollars, isFundamental, ofPeriod, periodsOf, usual, type FundamentalPreset } from './fundamental';
import { fundamentalAbout, fundamentalNotice, fundamentalText, fundamentalTip, periodChoices } from './fundamental-view';
import { colName } from './market';
import { EMPTY, presetScreen, queryOf, rangeText, readScreen } from './model';
import type { StockReply, StockRow } from './types';

const families = [...table.matchAll(/\{"(\w+)", "[A-Z_]+", "(\w+)", (true|false)\}/g)];

describe('columns of company reports', () => {
  it('are those of the server, with their periods', () => {
    const valued = [...table.matchAll(/^\t"(\w+)": +func\(r \*Row, x \*sheet\)/gm)].map((m) => m[1]);
    expect(families.length).toBeGreaterThan(30);
    expect([...families.flatMap((m) => [...m[2]].map((p) => `${m[1]}.${p}`)), ...valued].sort()).toEqual([...FUNDAMENTAL_IDS].sort());
    for (const [, id, , dollars] of families) expect([id, inDollars(usual(familyOf(`${id}.q`) as never))]).toEqual([id, dollars === 'true']);
  });

  it('have a place in the menus and their words', () => {
    const inMenus = (Object.values(FUNDAMENTAL_GROUPS).flat() as string[]).map((id) => familyOf(id) ?? id);
    expect([...new Set(inMenus)].sort()).toEqual([...new Set(FUNDAMENTAL_IDS.map((id) => familyOf(id) ?? id))].sort());
    for (const id of FUNDAMENTAL_IDS) {
      expect(colName(id)).not.toContain('mkt.');
      expect(fundamentalAbout(id)).not.toContain('mkt.');
      if (!id.startsWith('book') && id !== 'divShare') expect(FUNDAMENTAL_RANGES[id]?.length, id).toBeGreaterThan(1);
    }
    for (const id of Object.keys(FUNDAMENTAL_PRESETS)) expect(t(`mkt.preset.${id}`)).not.toContain('mkt.');
    for (const [id, cols] of Object.entries(FUNDAMENTAL_SETS)) {
      expect(t(`mkt.set.${id}`)).not.toContain('mkt.');
      for (const c of cols) if (!['price', 'cap', 'pe'].includes(c)) expect(isFundamental(c)).toBe(true);
    }
    expect(isFundamental('roe.q')).toBe(false);
  });

  it('change their period', () => {
    expect(ofPeriod('roe.t', 'y')).toBe('roe.y');
    expect(ofPeriod('roe.t', 'q')).toBeUndefined();
    expect(ofPeriod('pe', 'q')).toBeUndefined();
    expect(periodsOf('cash')).toEqual(['q', 'y']);
    expect(periodChoices('revenue.q').map((x) => x.id)).toEqual(['revenue.q', 'revenue.y', 'revenue.t']);
    expect(periodChoices('ps')).toEqual([]);
    expect(colName('roe.t')).toBe('ROE · 12 m');
  });

  it('are asked for by name and survive in a saved screen', () => {
    expect(decodeURIComponent(queryOf({ ...EMPTY, cols: ['price', 'roe.t', 'ps'], where: [{ col: 'cash.q', from: 1e9 }] }, { offset: 0, limit: 1 }))).toBe('sort=cap&dir=desc&offset=0&limit=1&cols=roe.t,ps&f=cash.q:1000000000:');
    for (const id of Object.keys(FUNDAMENTAL_PRESETS) as FundamentalPreset[]) expect(readScreen(JSON.parse(JSON.stringify(presetScreen(id))))).toEqual(presetScreen(id));
  });
});

describe('words', () => {
  const row = (r: Partial<StockRow>): StockRow => ({ symbol: 'US:AAPL', name: 'Apple', ...r });
  it('are those of the page of the statements', () => {
    expect(numberText('netM.t', 26.94)).toBe('26.9%');
    expect(numberText('revenueG.q', 8.02)).toBe('+8.0%');
    expect(numberText('revenue.t', 416.2e9)).toBe('416.20B');
    expect(numberText('epsD.q', 1.6)).toBe('1.60');
    expect(cellText('exDays', row({ exDays: 9, ex: '2027-01-02' }))).toBe('Jan 2');
    expect(cellText('exDays', row({}))).toBe('—');
    expect(rangeText({ from: 10 }, FUNDAMENTAL['roe.t'])).toBe('≥ 10%');
    expect(isSigned('revenueG.q', 1)).toBe(true);
    expect(isSigned('netM.q', 1)).toBe(false);
  });

  it('say of when a number is and why there is none', () => {
    expect(fundamentalTip('roe.t', row({ 'roe.t': 150, ends: { t: '2026-09-26' } }))).toContain('12 months to 2026-09-26');
    expect(fundamentalTip('ps', row({ ps: 8, ends: { t: '2026-09-26' } }))).toContain('2026-09-26');
    expect(fundamentalTip('revenue.t', row({ fundWhy: 'currency' }))).toContain('another currency');
    expect(fundamentalTip('netM.t', row({ fundWhy: 'currency' }))).toContain('Not told');
    expect(fundamentalTip('netM.t', row({ fundWhy: 'reading' }))).toContain('not been read yet');
    expect(fundamentalTip('exDays', row({ exDays: 9, ex: '2027-01-02' }))).toBe('Ex-date 2027-01-02, in 9 days');
    expect(fundamentalTip('price', row({}))).toBeUndefined();
  });

  it('say how many companies are read', () => {
    const r = (fundamentals: StockReply['fundamentals']): StockReply => ({ state: 'ok', rows: [], total: 3, count: 1501, asOf: 1, sources: [], fundamentals });
    expect(fundamentalText(r({ stocks: 1423 }))).toBe('· reports of 1,423');
    expect(fundamentalText(r({ stocks: 0, left: 1501 }))).toBe('· no reports read yet');
    expect(fundamentalText(r(undefined)) + fundamentalNotice(r({ stocks: 1423 }))).toBe('');
    expect(fundamentalNotice(r({ stocks: 1423, left: 3, until: 1.8e9 }))).toBe('');
    expect(fundamentalNotice(r({ stocks: 90, left: 1400, until: 1.8e9 }))).toContain('101 are done, 1,400 are left');
    expect(fundamentalNotice(r({ stocks: 90, left: 1400, next: 1.8e9 }))).toContain('has refused');
  });
});
