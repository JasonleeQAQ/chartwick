// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { registerPointerFocus } from './pointer-focus';

describe('a button pressed with the mouse', () => {
  let off: () => void;
  const el = (sel: string): HTMLElement => document.querySelector(sel) as HTMLElement;
  /** What a browser does: pointerdown, the focus moves, click. */
  const press = (sel: string, detail = 1): Element | null => {
    let during: Element | null = null;
    const b = el(sel);
    b.addEventListener('click', () => (during = document.activeElement), { once: true });
    b.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    b.focus();
    b.dispatchEvent(new MouseEvent('click', { bubbles: true, detail }));
    return during;
  };

  beforeEach(() => {
    document.body.innerHTML = '<div class="shell"><button id="a"></button><button id="b"></button><div id="row" tabindex="0"></div><input id="field"></div><div class="dialog"><button id="ok"></button></div>';
    off = registerPointerFocus();
  });
  afterEach(() => off());

  it('gives the keyboard back to the list before it does its work', () => {
    el('#row').focus();
    expect(press('#a')).toBe(el('#row'));
    expect(document.activeElement).toBe(el('#row'));
  });

  it('lets go of it when nothing had it, or another button or a field did', () => {
    press('#a');
    expect(document.activeElement).toBe(document.body);
    el('#b').focus();
    press('#a');
    expect(document.activeElement).toBe(document.body);
    el('#field').focus();
    press('#a');
    expect(document.activeElement).toBe(document.body);
  });

  it('keeps it when it was pressed with a key, or is in a dialog', () => {
    el('#row').focus();
    press('#a', 0);
    expect(document.activeElement).toBe(el('#a'));
    press('#ok');
    expect(document.activeElement).toBe(el('#ok'));
  });
});
