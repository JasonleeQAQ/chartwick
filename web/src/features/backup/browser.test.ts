import { expect, it } from 'vitest';
import { browserFile, MOST_BYTES, takeBrowserFile } from './browser';

const store = (entries: Record<string, string> = {}) => {
  const all = new Map(Object.entries(entries));
  return { all, getItem: (k: string) => all.get(k) ?? null, setItem: (k: string, v: string) => void all.set(k, v) };
};
const file = (settings: unknown, more: object = {}): string => JSON.stringify({ format: 'chartwick-browser', version: 1, settings, ...more });

it('takes how a browser shows the page to another one, and nothing else of it', () => {
  const look = {
    'chartwick.panels': '{"open":{"right":"watchlist","bottom":null},"size":{"right":420},"place":{"pine":"right"},"below":"details","share":0.4,"beside":true}',
    'chartwick.details': '{"on":true,"height":300}',
    'chartwick.pine.look': '{"wrap":true,"ruler":false,"map":true,"size":15}',
    'chartwick.markets.tab': 'heatmap',
    'chartwick.markets.every': '0',
    'chartwick.indicatorSettings': 'panel',
    'chartwick.tileColumns': '{"a table":{"0":true,"2":false}}',
  };
  const from = store({ ...look, 'chartwick.pine.draft': 'secret', 'chartwick.unsaved.a': 'secret', 'chartwick.bars': 'secret', other: 'secret' });
  const text = browserFile(from);
  expect(text).not.toContain('secret');
  const to = store({ other: 'mine' });
  expect(takeBrowserFile(text, to)).toBe(7);
  expect(Object.fromEntries(to.all)).toEqual({ ...look, other: 'mine' });
});

it('refuses another file, and one that is too large', () => {
  const to = store();
  for (const text of ['', 'null', '[]', '{', '{}', file({}, { format: 'chartwick-backup' }), file({}, { version: 2 }), file({ 'markets.tab': 'list' }, { fill: 'x'.repeat(MOST_BYTES) })]) expect(takeBrowserFile(text, to), text.slice(0, 40)).toBeNull();
  expect(to.all.size).toBe(0);
});

it('leaves out what it does not know, and values that are not right', () => {
  const to = store();
  const settings = {
    theme: 'light', 'unsaved.x': '{}', signout: 'all', __proto__x: '1', '../panels': '1',
    'markets.tab': '<img src=x>', 'calendar.tab': 7, details: '{"on":"yes","height":1e99}', 'pine.look': 'no json', panels: 5,
    tileColumns: JSON.stringify({ a: { 1: 'x', b: true, 3: true } }),
    options: JSON.stringify({ view: 'smile', draft: { legs: [{ kind: 'call' }], symbol: 5 }, more: 1 }),
  };
  expect(takeBrowserFile(file(settings), to)).toBe(4);
  expect([...to.all.keys()].sort()).toEqual(['chartwick.details', 'chartwick.options', 'chartwick.panels', 'chartwick.tileColumns']);
  expect(to.all.get('chartwick.details')).toBe('{}');
  expect(to.all.get('chartwick.tileColumns')).toBe('{"a":{"3":true}}');
  expect(JSON.parse(to.all.get('chartwick.options') ?? '')).toMatchObject({ view: 'smile', draft: { legs: [], symbol: '' } });
});
