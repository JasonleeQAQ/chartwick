// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { pushOverlay } from '../ui/overlay-open';
import { registerPullDown } from './pull-down';

describe('a sheet pulled down by its head', () => {
  let off: () => void;
  let pop: () => void;
  const dismiss = vi.fn();
  const el = (sel: string): HTMLElement => document.querySelector(sel) as HTMLElement;
  const send = (type: string, target: EventTarget, y: number, at: number, more: PointerEventInit = {}): void => {
    const ev = new PointerEvent(type, { bubbles: true, clientY: y, pointerId: 1, isPrimary: true, pointerType: 'touch', ...more });
    Object.defineProperty(ev, 'timeStamp', { value: at });
    target.dispatchEvent(ev);
  };
  const pull = (sel: string, dy: number, ms: number, last = 'pointerup', more: PointerEventInit = {}): void => {
    send('pointerdown', el(sel), 100, 1000, more);
    send('pointermove', window, 100 + dy, 1000 + ms, more);
    send(last, window, 100 + dy, 1000 + ms, more);
  };

  beforeEach(() => {
    window.innerWidth = 390;
    document.body.innerHTML = '<div class="menu-sheet"><div class="menu-sheet-title"></div><button class="menu-item"></button></div>';
    dismiss.mockReset();
    pop = pushOverlay({ el: el('.menu-sheet'), dismiss, modal: true });
    off = registerPullDown();
  });
  afterEach(() => {
    off();
    pop();
  });

  it('closes when it is pulled far', () => {
    pull('.menu-sheet-title', 120, 1000);
    expect(dismiss).toHaveBeenCalledTimes(1);
  });

  it('closes when it is thrown', () => {
    pull('.menu-sheet-title', 40, 50);
    expect(dismiss).toHaveBeenCalledTimes(1);
  });

  it('follows the finger and goes back after a short pull', () => {
    send('pointerdown', el('.menu-sheet-title'), 100, 1000);
    send('pointermove', window, 140, 1500);
    expect(el('.menu-sheet').style.translate).toBe('0 40px');
    send('pointerup', window, 140, 1500);
    expect(el('.menu-sheet').style.translate).toBe('');
    expect(dismiss).not.toHaveBeenCalled();
  });

  it('is no throw for the browser, which would swallow the next tap; other moves are', () => {
    const refused = (): boolean => !window.dispatchEvent(new Event('touchmove', { cancelable: true }));
    expect(refused()).toBe(false);
    send('pointerdown', el('.menu-sheet-title'), 100, 1000);
    expect(refused()).toBe(true);
    send('pointerup', window, 100, 1100);
    expect(refused()).toBe(false);
    send('pointerdown', el('.menu-item'), 100, 1200);
    expect(refused()).toBe(false);
  });

  it('a second finger changes nothing', () => {
    send('pointerdown', el('.menu-sheet-title'), 100, 1000);
    send('pointermove', window, 140, 1500);
    send('pointerdown', el('.menu-item'), 300, 1600, { pointerId: 2, isPrimary: false });
    send('pointerup', window, 140, 2000);
    expect(el('.menu-sheet').style.translate).toBe('');
    expect(dismiss).not.toHaveBeenCalled();
  });

  it('stays when the system takes the finger away', () => {
    pull('.menu-sheet-title', 200, 100, 'pointercancel');
    expect(dismiss).not.toHaveBeenCalled();
  });

  it('leaves the rows, the mouse and a wide window alone', () => {
    pull('.menu-item', 200, 100);
    pull('.menu-sheet-title', 200, 100, 'pointerup', { pointerType: 'mouse' });
    window.innerWidth = 1200;
    pull('.menu-sheet-title', 200, 100);
    expect(dismiss).not.toHaveBeenCalled();
  });
});
