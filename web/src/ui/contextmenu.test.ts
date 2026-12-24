// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { contextMenus, type MenuContext } from '../core/contextmenu';
import { showContextMenus } from './context-view';
import { installContextMenus, menuTarget } from './contextmenu';
import { h } from './dom';
import { pushOverlay } from './overlay-open';

let off: () => void;
let opened: MenuContext[];
let box: HTMLElement;

const pointer = (type: string, x: number, y: number, more: PointerEventInit = {}, el: Element = box): void =>
  void el.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, pointerId: 1, pointerType: 'touch', ...more }));

beforeEach(() => {
  vi.useFakeTimers();
  const both = [installContextMenus(), showContextMenus()];
  off = () => both.forEach((f) => f());
  opened = [];
  vi.spyOn(contextMenus, 'open').mockImplementation((ctx) => opened.push(ctx) > 0);
  box = h('div', null, h('input', { type: 'text' }));
  document.body.append(box);
  menuTarget(box, () => ({ target: 'watchlist.row', ids: ['A'] }));
});

afterEach(() => {
  off();
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

describe('long press', () => {
  it('opens after half a second and swallows the click that follows', () => {
    const click = vi.fn();
    box.addEventListener('click', click);
    pointer('pointerdown', 10, 10);
    vi.advanceTimersByTime(480);
    expect(opened).toHaveLength(0);
    vi.advanceTimersByTime(40);
    expect(opened[0]).toMatchObject({ target: 'watchlist.row', ids: ['A'], x: 10, y: 10, origin: 'touch' });
    pointer('pointerup', 10, 10);
    box.click();
    expect(click).not.toHaveBeenCalled();
    vi.advanceTimersByTime(300);
    box.click();
    expect(click).not.toHaveBeenCalled();
    // A new touch is one of its own.
    pointer('pointerdown', 10, 10);
    pointer('pointerup', 10, 10);
    box.click();
    expect(click).toHaveBeenCalledOnce();
  });

  it('marks no text: neither what the browser marked before it opened, nor what it would after', () => {
    const start = (): boolean => box.dispatchEvent(new Event('selectstart', { bubbles: true, cancelable: true }));
    const marked = { isCollapsed: true, removeAllRanges: vi.fn() };
    vi.spyOn(document, 'getSelection').mockReturnValue(marked as unknown as Selection);
    pointer('pointerdown', 10, 10);
    expect(start()).toBe(true);
    marked.isCollapsed = false;
    vi.advanceTimersByTime(520);
    expect(marked.removeAllRanges).toHaveBeenCalledOnce();
    expect(start()).toBe(false);
    pointer('pointerup', 10, 10);
    // What somebody marked before stays.
    pointer('pointerdown', 10, 10);
    vi.advanceTimersByTime(520);
    expect(opened).toHaveLength(2);
    expect(marked.removeAllRanges).toHaveBeenCalledOnce();
  });

  it('is given up by a moving finger, a second one, an early release and in a field', () => {
    pointer('pointerdown', 10, 10);
    pointer('pointermove', 20, 10);
    vi.advanceTimersByTime(700);
    pointer('pointerup', 20, 10);
    pointer('pointerdown', 10, 10);
    pointer('pointerdown', 50, 10, { pointerId: 2 });
    vi.advanceTimersByTime(700);
    pointer('pointerup', 10, 10);
    pointer('pointerup', 50, 10, { pointerId: 2 });
    pointer('pointerdown', 10, 10);
    vi.advanceTimersByTime(200);
    pointer('pointerup', 10, 10);
    vi.advanceTimersByTime(700);
    pointer('pointerdown', 10, 10, {}, box.querySelector('input') as Element);
    vi.advanceTimersByTime(700);
    expect(opened).toHaveLength(0);
  });
});

describe('right click', () => {
  const rightClick = (el: Element): boolean => {
    pointer('pointerdown', 5, 5, { pointerType: 'mouse', button: 2 }, el);
    const ev = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 5, clientY: 5, button: 2 });
    el.dispatchEvent(ev);
    return ev.defaultPrevented;
  };

  it('replaces the menu of the browser everywhere but in fields', () => {
    expect(rightClick(box)).toBe(true);
    expect(opened).toHaveLength(1);
    expect(rightClick(document.body)).toBe(true);
    expect(rightClick(box.querySelector('input') as Element)).toBe(false);
    expect(opened).toHaveLength(1);
  });

  it('gives a field its own menu until it is written in, though the press puts the cursor there', () => {
    const field = box.querySelector('input') as HTMLInputElement;
    field.dataset.ownMenu = '';
    const press = (): boolean => {
      pointer('pointerdown', 5, 5, { pointerType: 'mouse', button: 2 }, field);
      field.focus(); // as the browser does before it asks for the menu
      const ev = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 5, clientY: 5, button: 2 });
      field.dispatchEvent(ev);
      return ev.defaultPrevented;
    };
    expect([press(), press()]).toEqual([true, true]);
    expect(opened).toHaveLength(2);
    expect(document.activeElement).not.toBe(field);
    field.focus();
    expect(press()).toBe(false);
    expect(opened).toHaveLength(2);
  });

  it('takes a drag with the right button for no click, where the browser reports it on release', () => {
    const release = (x: number, more: MouseEventInit = {}): MouseEvent => {
      const ev = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: x, clientY: 5, button: 2, ...more });
      box.dispatchEvent(ev);
      return ev;
    };
    pointer('pointerdown', 5, 5, { pointerType: 'mouse', button: 2 });
    expect(release(60).defaultPrevented).toBe(true);
    expect(opened).toHaveLength(0);
    pointer('pointerdown', 5, 5, { pointerType: 'mouse', button: 2 });
    release(8);
    expect(opened).toHaveLength(1);
    pointer('pointerdown', 5, 5, { pointerType: 'mouse', button: 2 });
    expect(release(5, { shiftKey: true }).defaultPrevented).toBe(false);
    expect(opened).toHaveLength(1);
  });

  it('opens for the focused object with the keyboard', () => {
    box.tabIndex = 0;
    box.focus();
    box.dispatchEvent(new KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true, cancelable: true }));
    expect(opened[0]).toMatchObject({ target: 'watchlist.row', origin: 'keyboard' });
  });
});

describe('the menu key', () => {
  const key = (el: Element = document.body): boolean => el.dispatchEvent(new KeyboardEvent('keydown', { key: 'ContextMenu', bubbles: true, cancelable: true }));
  const overlay = (className: string, dismiss = vi.fn()): { el: HTMLElement; dismiss: ReturnType<typeof vi.fn>; pop(): void } => {
    const el = h('div', { class: className }, h('button', { type: 'button' }));
    document.body.append(el);
    const pop = pushOverlay({ el, dismiss: () => (dismiss(), pop()), modal: true });
    return { el, dismiss, pop };
  };

  it('closes the menus that are open, and none is opened by the same press', () => {
    const first = overlay('menu-pop');
    const second = overlay('menu-pop');
    key(box);
    expect(first.dismiss).toHaveBeenCalledOnce();
    expect(second.dismiss).toHaveBeenCalledOnce();
    expect(opened).toHaveLength(0);
  });

  it('works in a dialog, for what lies in it and not for what is behind', () => {
    const d = overlay('backdrop');
    const row = d.el.querySelector('button') as HTMLElement;
    menuTarget(row, () => ({ target: 'layout.item' }));
    box.tabIndex = 0;
    box.focus();
    key(box);
    expect(opened).toHaveLength(0);
    row.focus();
    key(row);
    expect(opened).toMatchObject([{ target: 'layout.item', origin: 'keyboard' }]);
    expect(d.dismiss).not.toHaveBeenCalled();
    d.pop();
  });
});

it('a place that shows a menu of its own counts as answered: the click of the finger is swallowed', () => {
  const click = vi.fn();
  const own = vi.fn(() => 'shown' as const);
  const button = h('button', { type: 'button', on: { click } });
  box.append(button);
  menuTarget(button, own);
  pointer('pointerdown', 5, 5, {}, button);
  vi.advanceTimersByTime(520);
  pointer('pointerup', 5, 5, {}, button);
  button.click();
  expect(own).toHaveBeenCalledOnce();
  expect(click).not.toHaveBeenCalled();
  expect(opened).toHaveLength(0);
});
