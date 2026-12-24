// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { Kept, returnTo } from './place';

describe('Kept', () => {
  it('knows what was left for half an hour', () => {
    let now = 0;
    const kept = new Kept<number>(() => now);
    kept.set('a', 7);
    now = 29 * 60_000;
    expect(kept.get('a')).toBe(7);
    now = 30 * 60_000;
    expect(kept.get('a')).toBeUndefined();
    expect(kept.get('b')).toBeUndefined();
  });
});

describe('returnTo', () => {
  /** A list that is as long as the test says */
  const make = () => {
    const root = document.createElement('div');
    const list = document.createElement('div');
    list.className = 'x';
    root.append(list);
    let [top, most] = [0, 0];
    Object.defineProperty(list, 'scrollTop', { get: () => top, set: (v: number) => (top = Math.min(most, v)) });
    Object.defineProperty(list, 'scrollHeight', { get: () => most });
    return { root, list, grow: (to: number) => { most = to; list.append(document.createElement('p')); } };
  };
  const seen = () => new Promise((done) => setTimeout(done, 0));

  it('goes there as soon as the list is long enough, until somebody scrolls it', async () => {
    const { root, list, grow } = make();
    const stop = returnTo(root, '.x', 300);
    grow(100);
    await seen();
    expect(list.scrollTop).toBe(100);
    grow(500);
    await seen();
    expect(list.scrollTop).toBe(300);
    // Parts that come in above do not take it along.
    expect(list.style.overflowAnchor).toBe('none');
    list.scrollTop = 0;
    grow(600);
    await seen();
    expect(list.scrollTop).toBe(0);
    expect(list.style.overflowAnchor).toBe('');
    expect(stop()).toBe(false);
  });

  it('leaves it to the reader who scrolls first', async () => {
    const { root, list, grow } = make();
    const stop = returnTo(root, '.x', 300);
    root.dispatchEvent(new Event('wheel'));
    grow(500);
    await seen();
    expect(list.scrollTop).toBe(0);
    expect(stop()).toBe(false);
  });

  it('stays there while the list is taken away and comes again', async () => {
    const { root, list, grow } = make();
    const stop = returnTo(root, '.x', 300);
    grow(500);
    await seen();
    grow(0);
    list.scrollTop = 0;
    await seen();
    grow(500);
    await seen();
    expect(list.scrollTop).toBe(300);
    expect(stop()).toBe(false);
  });

  it('says that it was still on its way', () => {
    vi.useFakeTimers();
    const { root } = make();
    expect(returnTo(root, '.x', 300)()).toBe(true);
    expect(returnTo(root, '.x', 0)()).toBe(false);
    const stop = returnTo(root, '.x', 300);
    vi.advanceTimersByTime(10_000);
    expect(stop()).toBe(false);
    vi.useRealTimers();
  });
});
