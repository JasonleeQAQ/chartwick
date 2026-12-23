// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { Rows, type Line } from './rows';

const setup = (n: number) => {
  const el = document.createElement('div');
  document.body.append(el);
  Object.defineProperty(el, 'clientHeight', { value: 200, configurable: true });
  let seen: string[] = [];
  let made = 0;
  const rows = new Rows<Line>(el, {
    draw: (it, old) => {
      if (!old) made++;
      const e = old ?? document.createElement('p');
      e.textContent = it.key;
      return e;
    },
    isHead: (it) => it.key.startsWith('#'),
    seen: (items) => (seen = items.map((i) => i.key)),
    empty: () => null,
  });
  const items = Array.from({ length: n }, (_, i): Line => ({ key: i % 100 === 0 ? `#${i}` : `r${i}`, height: 20 }));
  rows.set(items);
  const scroll = async (top: number): Promise<void> => {
    el.scrollTop = top;
    el.dispatchEvent(new Event('scroll'));
    await new Promise((r) => requestAnimationFrame(r));
    await new Promise((r) => setTimeout(r, 5));
  };
  const height = (): number =>
    Array.from(el.children).reduce((sum, c) => sum + (c.className === 'wl-gap' ? parseFloat((c as HTMLElement).style.height) || 0 : 20), 0);
  return { el, rows, items, scroll, height, texts: () => Array.from(el.querySelectorAll('p'), (p) => p.textContent), seen: () => seen, made: () => made };
};

describe('a long list', () => {
  it('has only the lines near the visible ones, at the same height', async () => {
    const s = setup(1000);
    expect(s.texts().length).toBeLessThan(60);
    expect(s.seen()[0]).toBe('#0');
    await s.scroll(9000);
    expect(s.texts().length).toBeLessThan(80);
    // The heading they belong to is there although it is far above.
    expect(s.texts()[0]).toBe('#400');
    expect(s.seen()[0]).toBe('r450');
    expect(s.height()).toBe(20_000);
  });

  it('leaves elements alone that stay', async () => {
    const s = setup(300);
    const one = s.rows.element('r5');
    s.rows.set(s.items.filter((i) => i.key !== 'r3'));
    expect(s.rows.element('r5')).toBe(one);
    const before = s.made();
    await s.scroll(40);
    expect(s.made()).toBe(before);
  });

  it('scrolls to a line below the heading that stays on top', () => {
    const s = setup(1000);
    s.rows.reveal(700);
    expect(s.el.scrollTop).toBe(701 * 20 - 200);
    s.rows.reveal(650);
    expect(s.el.scrollTop).toBe(650 * 20 - 20);
  });

  it('keeps the element that is held', async () => {
    const s = setup(1000);
    const held = s.rows.element('r5') as HTMLElement;
    s.rows.hold(held);
    await s.scroll(9000);
    expect(held.isConnected).toBe(true);
    s.rows.hold(null);
    expect(held.isConnected).toBe(false);
  });
});
