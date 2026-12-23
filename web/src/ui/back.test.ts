// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BackSteps } from './back';

/** A browser's history with the page before ours at its start. */
class Fake {
  list: unknown[] = ['other page', null];
  i = 1;
  popped: () => void = () => undefined;
  get state(): unknown {
    return this.list[this.i];
  }
  pushState(s: unknown): void {
    this.list = [...this.list.slice(0, this.i + 1), s];
    this.i++;
  }
  go(n = 0): void {
    setTimeout(() => {
      this.i += n;
      this.popped();
    }, 5);
  }
}

describe('Back on a phone', () => {
  let h: Fake;
  let steps: BackSteps;
  const open: string[] = [];
  const place = (order: number, name: string) => ({ order, depth: () => open.filter((x) => x === name).length, close: () => void open.splice(open.lastIndexOf(name), 1) });
  const settle = () => vi.advanceTimersByTime(50);

  beforeEach(() => {
    vi.useFakeTimers();
    open.length = 0;
    h = new Fake();
    steps = new BackSteps(h, () => true);
    h.popped = steps.popped;
    steps.add(place(1, 'panel'));
    steps.add(place(2, 'dialog'));
    settle();
  });
  afterEach(() => vi.useRealTimers());

  const show = (...names: string[]): void => {
    open.push(...names);
    steps.changed();
    settle();
  };

  it('leaves the page when nothing is open', () => {
    h.go(-1);
    settle();
    expect(h.state).toBe('other page');
  });

  it('closes one thing at a time, the topmost first', () => {
    show('panel');
    show('dialog');
    show('dialog');
    h.go(-1);
    settle();
    expect(open).toEqual(['panel', 'dialog']);
    h.go(-1);
    settle();
    expect(open).toEqual(['panel']);
    h.go(-1);
    settle();
    expect([open.length, h.i]).toEqual([0, 1]);
  });

  it('takes the entry of what was closed with a button away', () => {
    show('panel');
    show('dialog');
    open.length = 0;
    steps.changed();
    settle();
    expect(h.i).toBe(1);
    // The next step back leaves, as if nothing had ever been open.
    h.go(-1);
    settle();
    expect(h.state).toBe('other page');
  });

  it('sees one thing closing and another opening as no change', () => {
    show('dialog');
    const go = vi.spyOn(h, 'go');
    open.splice(0, 1);
    steps.changed();
    open.push('panel');
    steps.changed();
    settle();
    expect([go.mock.calls.length, h.i]).toEqual([0, 2]);
  });

  it('something opened while on the way back has its entry afterwards', () => {
    show('dialog');
    open.length = 0;
    steps.changed();
    vi.advanceTimersByTime(1);
    open.push('panel');
    steps.changed();
    settle();
    expect([h.i, open]).toEqual([2, ['panel']]);
    h.go(-1);
    settle();
    expect(open).toEqual([]);
  });

  it('is not used without touch', () => {
    const quiet = new Fake();
    const off = new BackSteps(quiet, () => false);
    off.add({ order: 1, depth: () => 1, close: () => undefined });
    settle();
    expect(quiet.i).toBe(1);
  });
});
