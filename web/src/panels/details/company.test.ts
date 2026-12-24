// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CorporateEvent } from '../../chart/events/source';
import { PARTS, type Period } from './api';
import { listedText } from './profile';
import { isOld } from './block';
import { columns, quarterText, yearText } from './columns';
import { yearlyYields, yearOfDividends } from './dates';
import { newsTime, outside, webPage } from './news';
import { segmentsOffer, sheets } from './offer';
import { marginOf } from './reports';
import { readDetails } from './settings';

const paid = (date: string, amount?: number): CorporateEvent => ({ kind: 'dividend', date, amount }) as CorporateEvent;

describe('dividends of twelve months', () => {
  it('counts four of a quarterly payer, also when one came earlier than a year ago', () => {
    const list = [paid('2025-12-26', 1), paid('2026-03-20', 1), paid('2026-06-19', 1), paid('2026-09-18', 1), paid('2026-12-18', 1.1)];
    expect(yearOfDividends(list, '2026-12-23')).toBeCloseTo(4.1);
    expect(yearOfDividends(list, '2026-12-01')).toBeCloseTo(4);
  });
  it('counts twelve of a monthly and one of a yearly payer', () => {
    const months = Array.from({ length: 14 }, (_, i) => paid(new Date(Date.UTC(2025, 10 + i, 1)).toISOString().slice(0, 10), 0.1));
    expect(yearOfDividends(months, '2026-12-23')).toBeCloseTo(1.2);
    expect(yearOfDividends([paid('2025-05-10', 2), paid('2026-05-09', 3)], '2026-12-23')).toBe(3);
  });
  it('tells nothing of what it does not know, and of who stopped paying', () => {
    expect(yearOfDividends([paid('2026-06-19', 1), paid('2026-09-18')], '2026-12-23')).toBeNull();
    expect(yearOfDividends([paid('2024-06-19', 1)], '2026-12-23')).toBeNull();
    expect(yearOfDividends([], '2026-12-23')).toBeNull();
  });
});

describe('dividend yields by year', () => {
  const closes = { 2022: 40, 2023: 50, 2024: 100, 2025: 80, 2026: 90 };
  const show = (list: CorporateEvent[], prices: Record<string, number> = closes): string[] => yearlyYields(list, prices, '2026-12-23').map((y) => `${y.year} ${((100 * y.sum) / y.price).toFixed(2)}`);
  const whole = (l: string[]): string[] => l.filter((x) => !x.startsWith(' '));
  const quarters = (year: number, amount: number): CorporateEvent[] => ['03-10', '06-10', '09-10', '12-10'].map((d) => paid(`${year}-${d}`, amount));

  it('takes the last price of each year, and the last twelve months at the price of now', () => {
    expect(show([...quarters(2024, 1), ...quarters(2025, 1), ...quarters(2026, 2)])).toEqual(['2024 4.00', '2025 5.00', ' 8.89']);
  });
  it('leaves out a first year the list begins in, and years whose price or amount is not known', () => {
    expect(whole(show([paid('2023-12-10', 1), ...quarters(2024, 1), ...quarters(2025, 1)]))).toEqual(['2024 4.00', '2025 5.00']);
    expect(whole(show([...quarters(2023, 1), ...quarters(2024, 1).slice(1), paid('2024-03-10'), ...quarters(2025, 1)], { 2024: 100, 2025: 80 }))).toEqual(['2025 5.00']);
  });
  it('has nothing paid as 0, until today for who has stopped', () => {
    expect(show([...quarters(2022, 1), ...quarters(2024, 1)])).toEqual(['2022 10.00', '2023 0.00', '2024 4.00', '2025 0.00']);
    expect(show([])).toEqual([]);
  });
});

describe('reports', () => {
  const p = (revenue: number | null, income: number | null): Period => ({ end: '', revenue, income, operating: null, eps: null, cash: null, assets: null, liabilities: null, equity: null });
  it('has a margin only of a revenue', () => {
    expect([p(200, 50), p(200, -50), p(0, 5), p(null, 5), p(5, null)].map(marginOf)).toEqual([25, -25, null, null, null]);
  });
  it('names a period by the month it mostly ended in', () => {
    expect([quarterText('2026-09-26'), quarterText('2026-10-03'), yearText('2027-01-02'), yearText('2026-12-31')]).toEqual(['Sep ’26', 'Sep ’26', '2026', '2026']);
  });
  it('takes figures for old after 15 months', () => {
    const now = Date.UTC(2026, 11, 23);
    expect(['2024-12-31', '2025-09-22', '2025-09-23', '2025-12-31', '2026-09-26'].map((d) => isOld(d, now))).toEqual([true, true, false, false, false]);
  });
  it('draws a column for what is known, from zero down for a loss', () => {
    const c = columns([{ label: 'a', values: [10, -5] }, { label: 'b', values: [null, null] }], { width: 300, height: 100, classes: ['s1', 's2'], format: String, name: 'x' });
    const bars = Array.from(c.slots[0].querySelectorAll('rect:not(.dt-hit)'));
    expect(bars).toHaveLength(2);
    expect(c.slots[1].querySelectorAll('rect:not(.dt-hit)')).toHaveLength(0);
    const zero = Number(bars[0].getAttribute('y')) + Number(bars[0].getAttribute('height'));
    expect(Number(bars[1].getAttribute('y'))).toBeCloseTo(zero, 0);
  });
});

describe('what comes from outside', () => {
  afterEach(() => vi.unstubAllGlobals());
  it('opens pages of the web only, and does not say where from', () => {
    expect(['https://a.example/x', 'http://a.example', 'javascript:alert(1)', 'data:text/html,x', '//a.example', 'https:///x', undefined].map((u) => webPage(u) !== null)).toEqual([true, true, false, false, false, false, false]);
    const a = outside('https://a.example/', 'x', '<b>no</b>');
    expect([a.rel, a.target, a.textContent, a.children.length]).toEqual(['noopener noreferrer', '_blank', '<b>no</b>', 0]);
    expect(outside('javascript:alert(1)', 'x').hasAttribute('href')).toBe(false);
  });
  it('writes the time of today and the date of before', () => {
    const now = new Date(2026, 11, 22, 18, 0).getTime();
    expect(newsTime(new Date(2026, 11, 22, 9, 5).getTime() / 1000, now)).toBe('09:05');
    expect(newsTime(new Date(2026, 11, 21, 9, 5).getTime() / 1000, now)).toBe('Dec 21');
  });
  it('writes the first day at the exchange with what is known of it', () => {
    expect(listedText({ date: '1980-12-12', exchange: 'NASDAQ', price: 22 })).toBe('1980-12-12 · NASDAQ · $22.00');
    expect(listedText({ date: '2018-12-28', exchange: 'NYSE' })).toBe('2018-12-28 · NYSE');
    expect(listedText(undefined)).toBe('');
  });
  it('takes a refusal for one, so that it is asked again', async () => {
    const answer = (body: unknown): unknown => vi.stubGlobal('fetch', () => Promise.resolve(new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })));
    answer({ symbol: 'US:X', status: 'unavailable', asOf: 0 });
    await expect(PARTS.profile.load('US:X', '')).rejects.toThrow();
    answer({ symbol: 'US:X', status: 'none', asOf: 5 });
    expect(await PARTS.profile.load('US:X', '')).toEqual({ asOf: 5, data: null });
    answer({ symbol: 'US:X', status: 'off', asOf: 0 });
    segmentsOffer.set(true);
    expect(await PARTS.news.load('US:X', 'en')).toEqual({ asOf: 0, data: null, off: true });
    expect(sheets()).toContain('segments');
    expect((await PARTS.segments.load('US:X', '')).off).toBe(true);
    expect(sheets()).not.toContain('segments');
  });
  it('asks again soon while the price to earnings is not there', async () => {
    vi.stubGlobal('fetch', () => Promise.resolve(new Response('{"error":"not found"}', { status: 404, headers: { 'Content-Type': 'application/json' } })));
    expect(await PARTS.market.load('US:X', '')).toEqual({});
    const { age } = PARTS.market;
    expect(typeof age === 'function' && [age({}), age({ pe: 20 })]).toEqual([20_000, 300_000]);
  });
  it('reads settings of another version', () => {
    expect(readDetails({ reports: 'x', dividends: 7, hidden: ['news', 'gone'] })).toMatchObject({ reports: 'quarters', dividends: 'payments', hidden: ['news'] });
  });
});
