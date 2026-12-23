// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { panels } from './registry';

for (const [id, area] of [['a', 'right'], ['b', 'right'], ['c', 'right'], ['m', 'bottom']] as const) {
  panels.register({ id, title: id, icon: 'x', area, movable: id === 'm', order: 1, create: () => ({ destroy: () => undefined }) });
}
const right = (): Array<string | null> => [panels.current('right'), panels.below];

describe('two panels at the right', () => {
  beforeEach(() => {
    panels.setBelow(null);
    panels.move('m', 'bottom');
    panels.close('bottom');
    panels.close('right');
    panels.open('a');
  });

  it('are both open, and each button closes its own', () => {
    panels.setBelow('b');
    expect(right()).toEqual(['a', 'b']);
    expect([panels.isOpen('a'), panels.isOpen('b'), panels.isOpen('c')]).toEqual([true, true, false]);
    panels.toggle('b');
    expect(right()).toEqual(['a', null]);
    panels.setBelow('b');
    panels.toggle('a');
    expect(right()).toEqual(['b', null]);
    panels.toggle('b');
    expect(right()).toEqual([null, null]);
  });

  it('keep the lower one when another opens over it', () => {
    panels.setBelow('b');
    panels.open('b');
    expect(right()).toEqual(['a', 'b']);
    panels.open('c');
    expect(right()).toEqual(['c', 'b']);
    panels.swap();
    expect(right()).toEqual(['b', 'c']);
  });

  it('lets a movable panel go from either place', () => {
    panels.move('m', 'right');
    expect(right()).toEqual(['m', null]);
    panels.setBelow('a');
    panels.swap();
    expect(right()).toEqual(['a', 'm']);
    panels.move('m', 'bottom');
    expect([...right(), panels.current('bottom')]).toEqual(['a', null, 'm']);
  });
});

describe('what the browser has stored', () => {
  const from = async (raw: string): Promise<typeof panels> => {
    localStorage.setItem('chartwick.panels', raw);
    vi.resetModules();
    const { panels: p } = await import('./registry');
    p.register({ id: 'a', title: 'a', icon: 'x', area: 'right', order: 1, create: () => ({ destroy: () => undefined }) });
    p.register({ id: 'm', title: 'm', icon: 'x', area: 'bottom', movable: true, order: 1, create: () => ({ destroy: () => undefined }) });
    return p;
  };

  it('is used as far as it is whole, and a panel opens whatever it was', async () => {
    const damaged = [
      '{"open":', 'null', '5', '"text"', '[1,2]', '{"open":null,"size":null,"place":null,"below":null,"share":null}',
      '{"open":"right","size":"wide","place":[],"below":{},"share":"half"}',
      '{"open":{"right":["a"],"bottom":7},"size":{"right":"300","bottom":{}},"place":{"m":"left","a":"float"},"below":["a"],"share":1e999}',
    ];
    for (const raw of damaged) {
      const p = await from(raw);
      expect([p.current('right'), p.current('bottom'), p.below, p.size('right', 300), p.get('m')?.area, p.get('a')?.area], raw).toEqual([null, null, null, 300, 'bottom', 'right']);
      expect(p.share).toBeGreaterThan(0.1);
      expect(p.share).toBeLessThan(0.9);
      p.open('a');
      p.setSize('right', 320);
      const again = await from(localStorage.getItem('chartwick.panels') ?? '');
      expect([again.current('right'), again.size('right', 300)], raw).toEqual(['a', 320]);
    }
    const p = await from('{"open":{"right":"a","bottom":3},"size":{"right":410,"bottom":"tall"},"share":0.3}');
    expect([p.current('right'), p.current('bottom'), p.size('right', 300), p.size('bottom', 200), p.share]).toEqual(['a', null, 410, 200, 0.3]);
  });
});
