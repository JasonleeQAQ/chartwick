import { describe, expect, it } from 'vitest';
import { isoTime, toCsv } from './rows';

describe('csv', () => {
  it('quotes names, keeps numbers plain and gaps empty', () => {
    expect(toCsv({ columns: ['time', 'close', 'EMA "9", x'], rows: [['2026-12-21', 1234.5, null], ['2026-12-22', 0.1 + 0.2, NaN]] })).toBe(
      'time,close,"EMA ""9"", x"\r\n2026-12-21,1234.5,\r\n2026-12-22,0.3,',
    );
  });
  it('defuses names a spreadsheet would run, not negative numbers', () => {
    expect(toCsv({ columns: ['=HYPERLINK("x")', '@a', '-b'], rows: [[-1, 2, 3]] })).toBe('"\'=HYPERLINK(""x"")",\'@a,\'-b\r\n-1,2,3');
  });
});

describe('time', () => {
  const sec = Date.parse('2026-12-21T14:30:00Z') / 1000;
  it('carries the offset of the zone', () => {
    expect(isoTime(sec, '1h', 'America/New_York')).toBe('2026-12-21T09:30:00-05:00');
    expect(isoTime(sec, '1h', 'Asia/Kolkata')).toBe('2026-12-21T20:00:00+05:30');
    expect(isoTime(sec, '1h', 'UTC')).toBe('2026-12-21T14:30:00Z');
  });
  it('is a date for daily bars', () => {
    expect(isoTime(sec, '1D', 'America/New_York')).toBe('2026-12-21');
  });
});
