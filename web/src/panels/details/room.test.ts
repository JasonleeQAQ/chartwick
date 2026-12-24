// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PARTS } from './api';
import type { Block } from './block';
import { book } from './book';
import { Room } from './room';

describe('a block that stays on screen for days', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('asks again for all it shows once that is old, not only for the prices', async () => {
    vi.useFakeTimers();
    let title = 'yesterday';
    const news = vi.spyOn(PARTS.news, 'load').mockImplementation(async () => ({ status: 'ready', asOf: 1, data: [{ title }] }) as never);
    vi.spyOn(PARTS.info, 'load').mockResolvedValue({} as never);
    const block: Block = { id: 'news', draw: (c) => ({ body: String((c.get('news', 'en') as { data?: Array<{ title: string }> } | null | undefined)?.data?.[0].title) }) };
    const room = new Room(block, { symbol: () => 'US:ROOM', width: () => 300 });
    const off = book.events.on('changed', (x) => room.kinds.has(x.kind) && room.draw());
    room.draw();
    await vi.advanceTimersByTimeAsync(0);
    expect(room.el.textContent).toContain('yesterday');
    title = 'today';
    const minutes = async (n: number): Promise<void> => {
      for (let i = 0; i < n * 3; i++) {
        await vi.advanceTimersByTimeAsync(20_000);
        room.renew();
      }
      await vi.advanceTimersByTimeAsync(0);
    };
    await minutes(9);
    expect(news).toHaveBeenCalledTimes(1);
    await minutes(3);
    expect(news).toHaveBeenCalledTimes(2);
    expect(room.el.textContent).toContain('today');
    await minutes(60);
    expect(news.mock.calls.length).toBeLessThanOrEqual(8);
    off();
  });
});
