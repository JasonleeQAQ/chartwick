import { describe, expect, it } from 'vitest';
import { TABS } from '../features/markets/tabs';

type Table = { en: Record<string, string>; zh: Record<string, string> };

const tables = import.meta.glob<Table>('../**/*messages.ts', { eager: true, import: 'default' });
const sources = import.meta.glob<string>(['../**/*.ts', '!../**/*.test.ts'], { eager: true, query: '?raw', import: 'default' });

const vars = (s: string): string => Array.from(s.matchAll(/\{(\w+)\}/g), (m) => m[1]).sort().join();

describe('messages', () => {
  it('finds the tables', () => expect(Object.keys(tables).length).toBeGreaterThan(8));

  for (const [file, m] of Object.entries(tables)) {
    it(`${file}: every text in both languages, with the same variables`, () => {
      expect(Object.keys(m.zh).sort()).toEqual(Object.keys(m.en).sort());
      for (const k of Object.keys(m.en)) {
        expect(m.en[k].trim(), k).not.toBe('');
        expect(m.zh[k].trim(), k).not.toBe('');
        expect(vars(m.zh[k]), k).toBe(vars(m.en[k]));
      }
    });
  }

  it('defines every key once', () => {
    const seen = new Map<string, string>();
    for (const [file, m] of Object.entries(tables)) {
      for (const k of Object.keys(m.en)) {
        expect(seen.get(k), `${k} in ${file}`).toBeUndefined();
        seen.set(k, file);
      }
    }
  });

  it('has a text for every key the code names', () => {
    const known = new Set(Object.values(tables).flatMap((m) => Object.keys(m.en)));
    const missing: string[] = [];
    for (const [file, text] of Object.entries(sources)) {
      if (file.endsWith('messages.ts')) continue;
      for (const m of text.matchAll(/(?:\bt\(|\b(?:title|label|tip|header|placeholder): )'([a-z][\w-]*(?:\.[\w-]+)+)'/g)) {
        if (!known.has(m[1])) missing.push(`${file}: ${m[1]}`);
      }
    }
    expect(missing).toEqual([]);
  });

  it('has a name for every tab of the markets page', () => {
    const known = new Set(Object.values(tables).flatMap((m) => Object.keys(m.en)));
    expect(TABS.filter((id) => !known.has(`mkt.tab.${id}`))).toEqual([]);
  });
});
