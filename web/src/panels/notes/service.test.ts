// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { docs } from '../../core/docs';
import { closeAllOverlays } from '../../ui/overlay';
import { openNote } from './dialog';
import { noteId } from './service';

describe('the id of a note', () => {
  it('is one the server takes, and one per symbol', () => {
    const long = `US:SPY${'/US:QQQ*2'.repeat(24)}`;
    const symbols = ['US:SPY', 'US:SPY/QQQ', 'US:SPY*QQQ', 'BINANCE:BTC USDT', 'US:BRK.B', 'A/1', 'A\u02f1', `${long}+1`, `${long}+2`];
    for (const s of symbols) expect(noteId(s)).toMatch(/^[A-Za-z0-9_.:~|-]{1,160}$/);
    expect(new Set(symbols.map(noteId)).size).toBe(symbols.length);
    expect(noteId('US:SPY')).toBe('US:SPY');
  });
});

describe('writing a note', () => {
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
