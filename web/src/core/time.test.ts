import { describe, expect, it } from 'vitest';
import { formatClock, formatDate, formatDateTime, formatTick, intervalSeconds, isIntraday, parseInterval, zoneOffset } from './time';
import { intervalText, parseDateTime, parseTicks, stockCode } from './time-input';

describe('intervals in Chinese', () => {
  it('reads units and full-width digits', () => {
    const read = (text: string): string | null => parseInterval(intervalText(text));
    expect(['5分钟', '１５', '90分', '4小时', '2时', '日线', '3天', '周', '1个月', '30秒', '30m', '1M'].map(read)).toEqual(['5m', '15m', '90m', '4h', '2h', '1D', '3D', '1W', '1M', '30s', '30m', '1M']);
    expect(read('多少')).toBe(null);
  });
  it('knows a stock from an interval', () => {
    expect(['0700', '9988', '600519', '００７００', '700.hk'].map(stockCode)).toEqual(['0700', '9988', '600519', '00700', '700.hk']);
    expect(['5', '60', '240', '700', '1440', '999h', '10R', '2.5', ''].map(stockCode)).toEqual(Array(9).fill(null));
  });
});

describe('intervals', () => {
  it('reads the size of range bars', () => {
    expect([parseTicks('10R'), parseTicks(' 100 r '), parseTicks('0R'), parseTicks('R'), parseTicks('10')]).toEqual([10, 100, null, null, null]);
  });

  it('reads what people type', () => {
    const cases: Array<[string, string | null]> = [
      ['5', '5m'],
      ['45', '45m'],
      ['60', '1h'],
      ['90', '90m'],
      ['240', '4h'],
      ['1440', '1D'],
      ['30s', '30s'],
      ['60S', '1m'],
      ['2H', '2h'],
      ['d', '1D'],
      ['3d', '3D'],
      ['w', '1W'],
      ['1M', '1M'],
      ['1m', '1m'],
      ['M', '1M'],
      ['m', null],
      ['0', null],
      ['', null],
      ['13M', null],
      ['5x', null],
    ];
    for (const [text, want] of cases) expect([text, parseInterval(text)]).toEqual([text, want]);
  });

  it('knows lengths and kinds', () => {
    expect(intervalSeconds('45m')).toBe(2700);
    expect(intervalSeconds('3D')).toBe(259_200);
    expect(isIntraday('4h')).toBe(true);
    expect(isIntraday('1M')).toBe(false);
  });
});

describe('time zones', () => {
  const winter = Date.UTC(2026, 0, 15, 14, 30) / 1000;
  const summer = Date.UTC(2026, 6, 15, 13, 30) / 1000;

  it('follows daylight saving', () => {
    expect(zoneOffset('America/New_York', winter)).toBe(-5 * 3600);
    expect(zoneOffset('America/New_York', summer)).toBe(-4 * 3600);
    // US clocks changed on 8 March 2026 at 07:00 UTC.
    const change = Date.UTC(2026, 2, 8, 7) / 1000;
    expect(zoneOffset('America/New_York', change - 60)).toBe(-5 * 3600);
    expect(zoneOffset('America/New_York', change + 60)).toBe(-4 * 3600);
    expect(zoneOffset('Nowhere/Bad', winter)).toBe(0);
  });

  it('formats dates, clocks and ticks', () => {
    const ny = { zone: 'America/New_York' };
    expect(formatDateTime(winter, ny)).toBe('2026-01-15 09:30');
    expect(formatDate(winter, { zone: 'UTC', date: 'dmy' })).toBe('15/01/2026');
    expect(formatDate(winter, { zone: 'UTC', date: 'long' })).toBe("Thu 15 Jan '26");
    expect(formatClock(summer + 4 * 3600, { ...ny, hour12: true })).toBe('1:30 PM');
    expect(formatTick(winter, 0, ny)).toBe('2026');
    expect(formatTick(winter, 2, ny)).toBe('Jan 15');
    expect(formatTick(winter, 4, ny)).toBe('09:30:00');
  });

  it('reads a wall-clock time back', () => {
    expect(parseDateTime('2026-01-15 09:30', 'America/New_York')).toBe(winter);
    expect(parseDateTime('2026-07-15T09:30', 'America/New_York')).toBe(summer);
    expect(parseDateTime('2026-01-15', 'UTC')).toBe(Date.UTC(2026, 0, 15) / 1000);
    expect(parseDateTime('soon', 'UTC')).toBeNull();
  });
});
