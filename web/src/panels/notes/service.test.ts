// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { docs, type Doc } from '../../core/docs';
import { closeAllOverlays } from '../../ui/overlay';
import { openNote } from './dialog';
import { noteId, notes } from './service';

describe('the id of a note', () => {
  it('is one the server takes, and one per symbol', () => {
    const long = `US:SPY${'/US:QQQ*2'.repeat(24)}`;
    const symbols = ['US:SPY', 'US:SPY/QQQ', 'US:SPY*QQQ', 'BINANCE:BTC USDT', 'US:BRK.B', 'A/1', 'A\u02f1', `${long}+1`, `${long}+2`];
    for (const s of symbols) expect(noteId(s)).toMatch(/^[A-Za-z0-9_.:~|-]{1,160}$/);
    expect(new Set(symbols.map(noteId)).size).toBe(symbols.length);
    expect(noteId('US:SPY')).toBe('US:SPY');
  });
});

const stored = (id: string, text: string, rev = 1): Doc<unknown> => ({ id, rev, updatedAt: 5, data: { symbol: id, text } });

describe('writing a note', () => {
  beforeEach(async () => {
    vi.spyOn(docs, 'list').mockResolvedValue([]);
    await notes.load();
  });
  afterEach(() => {
    closeAllOverlays();
    vi.restoreAllMocks();
  });

  it('keeps the text on screen until it is stored', async () => {
    const put = vi.spyOn(docs, 'put').mockRejectedValue(new Error('offline'));
    openNote('US:SPY');
    const text = document.querySelector<HTMLTextAreaElement>('.note-dialog textarea');
    const save = document.querySelector<HTMLButtonElement>('.note-dialog .btn.primary');
    if (!text || !save) throw new Error('no dialog');
    text.value = 'a long thought';
    save.click();
    await vi.waitFor(() => expect(document.querySelector('.toast')).not.toBeNull());
    expect(document.querySelector<HTMLTextAreaElement>('.note-dialog textarea')?.value).toBe('a long thought');
    put.mockResolvedValue({ id: 'US:SPY', rev: 1, updatedAt: 0, data: { symbol: 'US:SPY', text: 'a long thought' } });
    save.click();
    await vi.waitFor(() => expect(document.querySelector('.note-dialog')).toBeNull());
  });
});

describe('a note that is there already', () => {
  let stop: () => void = () => undefined;
  const area = (): HTMLTextAreaElement | null => document.querySelector('.note-dialog textarea');
  beforeEach(() => document.querySelectorAll('.toast').forEach((x) => x.remove()));
  afterEach(() => {
    stop();
    closeAllOverlays();
    vi.restoreAllMocks();
  });

  it('is not written over when the list could not be read, and none is shown as empty', async () => {
    const list = vi.spyOn(docs, 'list').mockRejectedValue(new Error('offline'));
    const put = vi.spyOn(docs, 'put').mockResolvedValue(stored('US:OLD', 'new') as never);
    stop = notes.start();
    await expect(notes.write('US:OLD', 'new')).rejects.toThrow('offline');
    openNote('US:OLD');
    await vi.waitFor(() => expect(document.querySelector('.toast')?.textContent).toContain('offline'));
    expect(area()).toBeNull();
    expect(put).not.toHaveBeenCalled();
    list.mockResolvedValue([stored('US:OLD', 'years of thought')] as never);
    openNote('US:OLD');
    await vi.waitFor(() => expect(area()?.value).toBe('years of thought'));
  });

  it('is waited for when the list is late', async () => {
    let come: (l: Doc<unknown>[]) => void = () => undefined;
    vi.spyOn(docs, 'list').mockReturnValue(new Promise((ok) => (come = ok as typeof come)) as never);
    stop = notes.start();
    openNote('US:LATE');
    openNote('US:LATE');
    expect(area()).toBeNull();
    come([stored('US:LATE', 'old text')]);
    await vi.waitFor(() => expect(area()?.value).toBe('old text'));
    expect(document.querySelectorAll('.note-dialog')).toHaveLength(1);
  });

  it('stays when it was changed in another window meanwhile', async () => {
    const list = vi.spyOn(docs, 'list').mockResolvedValue([stored('US:TWO', 'first')] as never);
    stop = notes.start();
    await notes.load();
    const put = vi.spyOn(docs, 'put').mockImplementation(async (_, __, data, o) => o?.merge?.({} as never, data) as never);
    await expect(notes.write('US:TWO', 'mine', undefined, { symbol: 'US:TWO', text: 'older' })).rejects.toThrow('another window');
    expect(put).not.toHaveBeenCalled();
    // Its news has not come yet: the server says that it has another one.
    await expect(notes.write('US:TWO', 'mine', undefined, { symbol: 'US:TWO', text: 'first' })).rejects.toThrow('another window');
    list.mockResolvedValue([stored('US:TWO', 'theirs', 2)] as never);
    await notes.load();
    expect(notes.get('US:TWO')?.text).toBe('theirs');
  });
});

describe('a list that was overtaken', () => {
  afterEach(() => vi.restoreAllMocks());

  it('is not taken for one that was read, and one\'s own note is no conflict', async () => {
    const come: Array<(l: Doc<unknown>[]) => void> = [];
    vi.spyOn(docs, 'list').mockImplementation((() => new Promise((ok) => come.push(ok as (typeof come)[number]))) as never);
    const put = vi.spyOn(docs, 'put').mockImplementation(async (_, id, data, o) => ({ id, rev: 2, updatedAt: 6, data: o?.merge?.(data, data) }) as never);
    notes.start()();
    const write = notes.write('US:RE', 'mine', undefined, null);
    const failed = expect(write).rejects.toThrow('another window');
    const stop = notes.start();
    come[0]?.([]);
    await new Promise((r) => setTimeout(r));
    expect(put).not.toHaveBeenCalled();
    come[1]?.([stored('US:RE', 'not read before')]);
    await failed;
    await notes.write('US:OWN', 'mine', undefined, null);
    expect(notes.get('US:OWN')?.text).toBe('mine');
    stop();
  });
});

describe('pictures of a note', () => {
  beforeEach(async () => {
    vi.spyOn(docs, 'list').mockResolvedValue([]);
    await notes.load();
  });
  afterEach(() => vi.restoreAllMocks());
  const shot = (id: string): { id: string; at: number; tf: string } => ({ id: `img-note-${id}`, at: 1, tf: '1D' });

  it('are kept with it, and their documents go with them', async () => {
    const put = vi.spyOn(docs, 'put').mockImplementation(async (_, id, data) => ({ id, rev: 1, updatedAt: 0, data }) as never);
    const del = vi.spyOn(docs, 'del').mockResolvedValue(undefined);
    await notes.write('US:KO', '', [shot('a'), shot('b')]);
    expect(put).toHaveBeenLastCalledWith('note', 'US:KO', { symbol: 'US:KO', text: '', pictures: [shot('a'), shot('b')] }, expect.anything());
    await notes.write('US:KO', 'text', undefined);
    expect(notes.get('US:KO')?.pictures).toHaveLength(2);
    await notes.write('US:KO', 'text', [shot('b')]);
    expect(del.mock.calls).toEqual([['misc', 'img-note-a']]);
    put.mockClear();
    await notes.write('US:KO', 'text', [shot('b')]);
    expect(put).not.toHaveBeenCalled();
    await notes.write('US:KO', '', []);
    expect(del.mock.calls.slice(1)).toEqual([['note', 'US:KO'], ['misc', 'img-note-b']]);
    expect(notes.get('US:KO')).toBeUndefined();
  });

  it('stays as it is when it cannot be stored', async () => {
    vi.spyOn(docs, 'put').mockRejectedValue(new Error('full'));
    const del = vi.spyOn(docs, 'del');
    await expect(notes.write('US:PEP', 'x', [shot('c')])).rejects.toThrow('full');
    expect(notes.get('US:PEP')).toBeUndefined();
    expect(del).not.toHaveBeenCalled();
  });

  it('are shown only when they are pictures', async () => {
    const get = vi.spyOn(docs, 'get').mockResolvedValue({ id: 'x', rev: 1, updatedAt: 0, data: { url: 'https://elsewhere/x.png' } } as never);
    expect(await notes.picture('img-note-a')).toBeNull();
    get.mockResolvedValue({ id: 'x', rev: 1, updatedAt: 0, data: { url: 'data:image/webp;base64,AAAA' } } as never);
    expect(await notes.picture('img-note-a')).toBe('data:image/webp;base64,AAAA');
  });
});
