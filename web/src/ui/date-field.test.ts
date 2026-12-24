// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { readDate } from './date-field';

describe('a typed date', () => {
  const read = (s: string): string | null => readDate(s, '2026-12-23');
  it('is read as people write it', () => {
    for (const s of ['2025-03-14', '2025/3/14', '2025.03.14', '20250314', ' 2025-3-14 ', '2025年3月14日']) expect(read(s), s).toBe('2025-03-14');
    expect(read('2025-03-14 9:30')).toBe('2025-03-14T09:30');
    expect(read('2025-03-14T09:30')).toBe('2025-03-14T09:30');
    expect(read('20250314 0930')).toBe('2025-03-14T09:30');
  });
  it('may be a year, a month, or a day of the last twelve months', () => {
    expect(read('2025')).toBe('2025-01-01');
    expect(read('2025-3')).toBe('2025-03-01');
    expect(read('2025年3月')).toBe('2025-03-01');
    expect(read('3/14')).toBe('2026-03-14');
    expect(read('12-24')).toBe('2025-12-24');
    expect(read('12-23')).toBe('2026-12-23');
  });
  it('may be the next such day, where it is one ahead', () => {
    const next = (s: string): string | null => readDate(s, '2026-12-23', true);
    expect([next('3/14'), next('12-23'), next('12-24'), next('2025-03-14')]).toEqual(['2027-03-14', '2026-12-23', '2026-12-24', '2025-03-14']);
  });
  it('is refused when there is no such day or time', () => {
    for (const s of ['', '2025-02-30', '2025-13-01', '14', 'yesterday', '2025-03-14 25:00', '02/02/0005', '2025-03-14 9']) expect(read(s), s).toBeNull();
  });
});
