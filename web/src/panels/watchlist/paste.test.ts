// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { charts, type ChartHost } from '../../chart/host';
import { store } from '../../core/store';
import { UndoStack } from '../../core/undo';
import { edits } from './edits';
import * as api from '../../net/api';
import { facts } from './facts';
import { addText, namesIn } from './paste';
import { watchlists } from './service';

const undo = new UndoStack();
const text = (id?: string): string => (watchlists.get(id)?.sections ?? []).map((s) => `${s.name}:${s.symbols.map((x) => x.symbol.slice(3)).join('')}`).join(' ');

beforeEach(() => {
  undo.clear();
  charts.use({ undo } as unknown as ChartHost);
  vi.spyOn(api, 'searchSymbols').mockReset().mockResolvedValue([]);
  vi.spyOn(facts, 'of').mockImplementation(async (names) => names.map((n) => (n === 'NONE' ? null : { symbol: n.includes(':') ? n : `US:${n}`, kind: 'stock' }) as never));
  const symbols = (l: string) => Array.from(l, (c) => ({ symbol: `US:${c}`, display: `my ${c}` }));
  store.init(
    {
      version: 2,
      activeWatchlist: 'w1',
      activeLayout: '',
      prefs: { 'watch.flags': { red: ['US:Q'] } },
      watchlists: [
        { id: 'w1', name: 'One', sections: [{ name: 'A', symbols: symbols('ABC') }, { name: 'B', symbols: symbols('DE') }] },
        { id: 'w2', name: 'Two', sections: [{ name: '', symbols: symbols('AZ') }] },
      ],
    },
    null,
  );
});

describe('symbols out of a text', () => {
  it('are names between commas or on lines, and nothing else', () => {
    expect(namesIn('NASDAQ:AAPL, MSFT\nBRK.B;NQ1!').flatMap((s) => s.names)).toEqual(['NASDAQ:AAPL', 'MSFT', 'BRK.B', 'NQ1!']);
    expect(namesIn('This is a sentence, not a list')).toEqual([]);
    expect(namesIn('{"chartwick":"drawing"}')).toEqual([]);
    expect(namesIn('')).toEqual([]);
  });

  it('are known by their code alone, as the search has it first', async () => {
    const asked = vi.spyOn(api, 'searchSymbols').mockImplementation(async (q) => [{ symbol: 'US:NON', code: 'NON' }, { symbol: 'US:F', code: q }] as never);
    vi.spyOn(facts, 'of').mockImplementation(async (names) => names.map((n) => (n.includes(':') ? { symbol: n, kind: 'stock' } : null) as never));
    await addText('f, US:G, XX:?', { after: 'US:B' });
    expect(text()).toBe('A:ABC B:DE');
    await addText('f, US:G', { after: 'US:B' });
    expect([text(), asked.mock.calls]).toEqual(['A:ABFGC B:DE', [['f']]]);
  });

  it('go below a row as one step; those that are there stay where they are', async () => {
    await addText('F,A,G,NONE', { after: 'US:B' });
    expect(text()).toBe('A:ABFGC B:DE');
    undo.undo();
    expect(text()).toBe('A:ABC B:DE');
    await addText('A,NONE');
    expect(undo.canUndo).toBe(false);
  });

  it('with sections fill those of the same name', async () => {
    await addText('###B,F,###New,G');
    expect(text()).toBe('A:ABC B:DEF New:G');
  });
});

describe('to another list', () => {
  it('is one step, keeps the labels and leaves nothing double', () => {
    edits.transfer(['US:A', 'US:D'], 'w2');
    expect(text()).toBe('A:BC B:E');
    expect(text('w2')).toBe(':DAZ');
    expect(watchlists.get('w2')?.sections[0].symbols[0].display).toBe('my D');
    undo.undo();
    expect(text()).toBe('A:ABC B:DE');
    expect(text('w2')).toBe(':AZ');
    undo.redo();
    expect(text('w2')).toBe(':DAZ');
  });

  it('changes nothing for a colour, a list of the market or the list itself', () => {
    for (const id of ['flag:red', 'hot:stocks:gainers', 'w1', 'gone']) edits.transfer(['US:A'], id);
    expect(text()).toBe('A:ABC B:DE');
    expect(undo.canUndo).toBe(false);
  });
});
