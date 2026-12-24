// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import type { AlertItem } from '../../net/types';
import { eventText } from '../../panels/alerts/event';
import type { Story } from './api';
import { empty, flip, hidePaper, isFiltered, isSet, ofList, ofSymbol, onlyMarket, onlyPaper, paramsOf, readFlow, sameFlow, without } from './flow';
import { freeName, moved } from './flows';
import './messages';
import { noticeOf } from './notice';
import { linesOf } from './rows';
import { titleOf } from './title';

describe('a flow of news', () => {
  it('is of a symbol or of a watchlist, never of both', () => {
    const list = ofList(ofSymbol(empty(), 'US:AAPL'), 'wl');
    expect([list.symbol, list.watchlist]).toEqual(['', 'wl']);
    const symbol = ofSymbol({ ...list, markets: ['crypto'] }, 'US:AAPL');
    expect([symbol.symbol, symbol.watchlist, symbol.markets]).toEqual(['US:AAPL', '', []]);
    expect(readFlow({ symbol: 'US:AAPL', watchlist: 'wl' })).toMatchObject({ symbol: 'US:AAPL', watchlist: '' });
  });

  it('reads what another version or a broken file has', () => {
    for (const x of [null, 7, 'a', [], { markets: 'crypto', papers: [1, null], langs: ['fr'], what: 'all', words: {} }]) expect(readFlow(x)).toEqual(empty());
    expect(readFlow({ markets: ['economy', 'moon', 'crypto', 'crypto'] }).markets).toEqual(['crypto', 'economy']);
    expect(readFlow({ words: 'x'.repeat(500) }).words).toHaveLength(90);
  });

  it('shows only one paper, or hides it; the same again takes it back', () => {
    const one = onlyPaper(hidePaper(empty(), 'B'), 'A');
    expect([one.papers, one.without]).toEqual([['A'], []]);
    expect(onlyPaper(one, 'A').papers).toEqual([]);
    const hidden = hidePaper({ ...empty(), papers: ['A', 'B'] }, 'A');
    expect([hidden.papers, hidden.without]).toEqual([['B'], ['A']]);
    expect(hidePaper(hidden, 'A').without).toEqual([]);
    expect(onlyMarket(onlyMarket(empty(), 'crypto'), 'crypto').markets).toEqual([]);
    expect(flip(flip([], 'a'), 'a')).toEqual([]);
  });

  it('knows what is set, and clears it part by part', () => {
    const f = { ...ofSymbol(empty(), 'US:AAPL'), what: 'both' as const, without: ['A'], not: 'x' };
    expect((['about', 'markets', 'what', 'langs', 'papers', 'words'] as const).filter((p) => isSet(f, p))).toEqual(['about', 'what', 'papers', 'words']);
    const clear = (['about', 'what', 'papers', 'words'] as const).reduce(without, f);
    expect(isFiltered(clear)).toBe(false);
    expect(sameFlow(clear, empty())).toBe(true);
    expect(sameFlow({ ...empty(), papers: ['A', 'B'] }, { ...empty(), papers: ['B', 'A'] })).toBe(true);
    expect(sameFlow(f, empty())).toBe(false);
  });

  it('names each paper by itself in the request: a name may have a comma', () => {
    const q = new URLSearchParams(paramsOf({ ...empty(), papers: ['A, B', 'C&D'], markets: ['crypto', 'economy'] }, 60));
    expect(q.getAll('paper')).toEqual(['A, B', 'C&D']);
    expect([q.get('market'), q.get('limit'), q.has('symbol'), q.has('words')]).toEqual(['crypto,economy', '60', false, false]);
  });
});

describe('saved flows', () => {
  it('get a name of their own', () => {
    expect(freeName('Chips', [])).toBe('Chips');
    expect(freeName('Chips', ['Chips', 'Chips (2)'])).toBe('Chips (3)');
    expect(freeName('Chips (2)', ['Chips', 'Chips (2)'])).toBe('Chips (3)');
  });
  it('move by a step, not past the ends', () => {
    expect(moved(['a', 'b', 'c'], 'c', -1)).toEqual(['a', 'c', 'b']);
    expect(moved(['a', 'b', 'c'], 'c', 1)).toEqual(['a', 'b', 'c']);
    expect(moved(['a', 'b', 'c'], 'x', 1)).toEqual(['a', 'b', 'c']);
  });
});

const story = (p: Partial<Story>): Story => ({ id: '1', kind: 'filing', title: 'FORM 8-K', url: 'https://x', time: 0, source: 'SEC', paper: '', ...p });
describe('what is written', () => {
  it('calls a filing by what it means', () => {
    expect(titleOf(story({ form: '8-K', items: ['2.02', '9.01'] }))).toBe('8-K · Results');
    expect(titleOf(story({ form: '10-Q/A' }))).toBe('10-Q/A · Quarterly report');
    expect(titleOf(story({ form: '144', title: 'Notice of sale' }))).toBe('144 · Notice of sale');
    expect(titleOf(story({ kind: 'news', title: 'A title' }))).toBe('A title');
  });
  it('is no formula in a spreadsheet the list is pasted into', () => {
    const of = (title: string, paper: string): Story => ({ id: title, kind: 'news', title, paper, source: 'P', url: 'https://a.example/1', time: 1_797_000_000 }) as Story;
    const rows = linesOf([of('=HYPERLINK("https://b.example","Fed")', '@paper'), of('+1+cmd', '-x'), of('Fed\tholds\nrates', 'Paper')]).split('\n');
    expect(rows.map((r) => r.split('\t').slice(1))).toEqual([
      ['\'=HYPERLINK("https://b.example","Fed")', "'@paper", 'https://a.example/1'],
      ["'+1+cmd", "'-x", 'https://a.example/1'],
      ['Fed holds rates', 'Paper', 'https://a.example/1'],
    ]);
  });

  it('says what an alert waits for', () => {
    expect(eventText({ kind: 'story', words: 'chips', not: 'gold' })).toBe('New story · with chips · without gold');
    expect(eventText({ kind: 'earnings', days: 1 })).toBe('Earnings report within a day');
    expect(eventText({ kind: 'earnings', days: 0 })).toBe('Earnings report today');
    expect(eventText({ kind: 'filing', forms: ['8-K'] })).toBe('New company filing · 8-K, current reports');
    expect(eventText({ kind: 'filing', forms: ['144'] })).toBe('New company filing · 144');
  });
});

describe('the switch for a notice', () => {
  const alert = (event: object, more: object = {}): AlertItem => ({ id: 'a', symbol: 'US:AAPL', enabled: true, trigger: 'every', conditions: [{ left: { type: 'event', event }, op: 'happens' }], ...more }) as unknown as AlertItem;
  it('is the alert on every story, not one with words, paused, once, or about something else', () => {
    const x = { symbol: 'US:AAPL' };
    expect(noticeOf([alert({ kind: 'story', lang: 'en' })], x)?.id).toBe('a');
    const others = [alert({ kind: 'story', words: 'chips' }), alert({ kind: 'story' }, { enabled: false }), alert({ kind: 'story' }, { trigger: 'once' }), alert({ kind: 'filing' }), alert({ kind: 'story' }, { symbol: 'US:MSFT' }), alert({ kind: 'story', flow: 'f' }, { symbol: '' })];
    expect(noticeOf(others, x)).toBeUndefined();
    expect(noticeOf(others, { flow: 'f' })).toBe(others[5]);
  });
});
