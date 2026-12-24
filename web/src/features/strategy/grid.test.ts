// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createGrid } from './grid';
import { columns } from './sample.test-data';
import { pickTrades, tradeAt } from './trades';

const HEIGHT = 420;

describe('a list of 20,000 trades', () => {
  const c = columns(Array.from({ length: 20_000 }, (_, i) => ((i * 7919) % 101) - 50));
  const list = Array.from({ length: 20_000 }, (_, i) => tradeAt(c, i));
  const onRow = vi.fn();
  const make = () => {
    const g = createGrid<(typeof list)[number]>({ label: 'trades', rowHeight: 42, key: (x) => String(x.i), empty: 'none', onSort: vi.fn(), onRow });
    Object.defineProperty(g.el, 'clientHeight', { value: HEIGHT });
    document.body.append(g.el);
    g.setColumns([{ id: 'no', title: 'Trade', width: 80, cell: (x) => `#${x.no}` }]);
    return g;
  };
  const shown = (el: HTMLElement): string[] => Array.from(el.querySelectorAll('.st-row'), (r) => r.textContent ?? '');
  beforeEach(() => {
    document.body.replaceChildren();
    onRow.mockClear();
  });

  it('has only the rows on the screen in the page', () => {
    const g = make();
    g.setRows(pickTrades(list, 'all', '', (x) => x.no, 'desc'), { column: 'no', dir: 'desc' });
    expect(shown(g.el)[0]).toBe('#20000');
    expect(shown(g.el).length).toBeLessThan(30);
    expect(g.el.querySelector<HTMLElement>('.st-grid-body')?.style.height).toBe(`${20_000 * 42}px`);
    expect(g.el.getAttribute('aria-rowcount')).toBe('20001');
    g.destroy();
  });

  it('brings a chosen trade into view, and opens the one that is clicked', () => {
    const g = make();
    g.setRows(list, null);
    g.select('12345');
    expect(shown(g.el)).toContain('#12346');
    expect(g.el.querySelectorAll('.selected')).toHaveLength(1);
    g.el.querySelector<HTMLElement>('.st-row')?.click();
    expect(onRow).toHaveBeenCalledOnce();
    g.setRows([], null);
    expect(g.el.textContent).toContain('none');
    g.destroy();
  });

  it('has a last line that is no row, and stays when there are none', () => {
    const g = make();
    const foot = (): HTMLElement | null => g.el.querySelector('.st-foot');
    g.setRows(list, null);
    expect(foot()).toBeNull();
    g.setFoot(list[7]);
    expect([foot()?.textContent, foot()?.dataset.row, g.el.lastElementChild === foot()]).toEqual(['#8', undefined, true]);
    foot()?.click();
    expect(onRow).not.toHaveBeenCalled();
    g.setFoot(null);
    expect(foot()).toBeNull();
    g.destroy();
  });

  it('moves with the arrow keys and opens with Enter', () => {
    const g = make();
    g.setRows(list, null);
    const press = (key: string) => g.el.dispatchEvent(new KeyboardEvent('keydown', { key }));
    press('ArrowDown');
    press('ArrowDown');
    onRow.mockClear();
    press('Enter');
    expect(onRow.mock.calls[0][0].no).toBe(2);
    press('End');
    expect(shown(g.el)).toContain('#20000');
    g.destroy();
  });
});
