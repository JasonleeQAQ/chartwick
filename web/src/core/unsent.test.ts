// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import { keptText } from './kept-text';
import { unsent } from './unsent';

afterEach(() => {
  vi.useRealTimers();
  localStorage.clear();
  sessionStorage.clear();
});

it('after signing out only the look of the page is left in the browser', () => {
  const look = ['chartwick.lang', 'chartwick.markets.tab', 'chartwick.panels', 'chartwick.theme'];
  const own = ['chartwick.pine.draft', 'chartwick.pine.recent', 'chartwick.options', 'chartwick.drawings', 'chartwick.compare', 'chartwick.indicator', 'chartwick.unsaved.a', 'chartwick.unsent.doc.a/layout/b', 'chartwick.portfolio.unsent.a', 'chartwick.something.new'];
  for (const k of [...look, ...own, 'other']) localStorage.setItem(k, 'x');
  for (const k of ['chartwick.tabColor', 'chartwick.replay', 'chartwick.notices']) sessionStorage.setItem(k, 'x');
  unsent.forget();
  expect(Object.keys(localStorage).sort()).toEqual([...look, 'other']);
  expect(Object.keys(sessionStorage)).toEqual(['chartwick.tabColor']);
});

it('what was entered and never sent is forgotten after a month', () => {
  vi.useFakeTimers();
  const day = (n: number): void => void vi.setSystemTime(Date.now() + n * 86_400_000);
  const now = Date.now() / 1000;
  const entries = {
    'chartwick.unsaved.a': { at: now },
    'chartwick.unsent.doc.a/layout/b': { at: now },
    'chartwick.portfolio.unsent.a': { at: 0, since: now, items: [] },
    // Of the version before, which has not noted when.
    'chartwick.portfolio.unsent.old': { at: 0, items: [] },
    'chartwick.unsent.text.old': { text: 'x', old: '' },
  };
  for (const [k, v] of Object.entries(entries)) localStorage.setItem(k, JSON.stringify(v));
  localStorage.setItem('chartwick.unsent.doc.damaged', '{"at":');
  keptText.set('note', { text: 'half a', old: '' });
  day(29);
  keptText.set('later', { text: 'new', old: '' });
  unsent.sweep();
  expect(Object.keys(localStorage)).toHaveLength(8);
  day(2);
  unsent.sweep();
  expect(Object.keys(localStorage).sort()).toEqual(['chartwick.portfolio.unsent.old', 'chartwick.unsent.doc.damaged', 'chartwick.unsent.text.later', 'chartwick.unsent.text.old']);
});
