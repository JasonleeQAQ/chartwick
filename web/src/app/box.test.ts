// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { openBox } from './box';

const press = (key: string): boolean => window.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));

/** A box that is still loading: what is typed goes in, `there` lets it open. */
function loading(text?: string) {
  const input = document.createElement('input');
  const entered = vi.fn();
  input.addEventListener('keydown', (ev) => ev.key === 'Enter' && entered(input.value));
  let there = (): void => undefined;
  const open = vi.fn((_m: unknown, all: string | undefined) => {
    input.value = all ?? '';
    document.body.append(input);
    input.focus();
  });
  const load = (): Promise<unknown> => new Promise((done) => (there = () => done(null)));
  const done = openBox(text, load, open);
  return { open, entered, type: (more: string) => void openBox(more, load, open), ready: () => (there(), done) };
}

afterEach(() => document.body.replaceChildren());

describe('a box whose code is on its way', () => {
  it('gets the letters, Backspace and Enter that came before it', async () => {
    const b = loading('n');
    b.type('v');
    b.type('d');
    b.type('x');
    expect(press('Backspace')).toBe(false); // not for the page
    b.type('a');
    press('Enter');
    b.type('z'); // no longer meant for it
    await b.ready();
    expect(b.open).toHaveBeenCalledTimes(1);
    expect(b.entered.mock.calls).toEqual([['nvda']]);
    expect(press('Enter')).toBe(true); // the page has its keys again
  });

  it('sends off the form of the box', async () => {
    const b = loading('15');
    const form = document.createElement('form');
    const sent = vi.fn((ev: Event) => ev.preventDefault());
    form.addEventListener('submit', sent);
    document.body.append(form);
    b.open.mockImplementation(() => {
      const input = document.createElement('input');
      form.append(input);
      input.focus();
    });
    press('Enter');
    await b.ready();
    expect(sent).toHaveBeenCalledTimes(1);
  });

  it('does not open after Escape', async () => {
    const b = loading('n');
    press('Escape');
    await b.ready();
    expect(b.open).not.toHaveBeenCalled();
  });

  it('takes no Enter without a text: that was the button', async () => {
    const b = loading();
    press('Enter');
    await b.ready();
    expect(b.open).toHaveBeenCalledTimes(1);
    expect(b.entered).not.toHaveBeenCalled();
  });
});
