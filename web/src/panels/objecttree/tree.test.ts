import { describe, expect, it } from 'vitest';
import { arrangeTree, type TreeItem } from './tree';

const line = (id: string, group?: string): TreeItem => ({ id, title: id, group, menu: { ids: [id] } }) as unknown as TreeItem;
const group = (id: string, ids: string[], parent?: string): TreeItem => ({ id, title: id, isGroup: true, group: parent, menu: { ids } }) as unknown as TreeItem;
const show = (all: TreeItem[], want = '', folded: string[] = []): string[] => arrangeTree(all, want, new Set(folded)).map((i) => `${'-'.repeat(i.depth)}${i.id}`);

describe('the lines of the object tree', () => {
  const all = [line('a'), line('b', 'in'), line('c', 'out'), line('d', 'gone'), group('in', ['b'], 'out'), group('out', ['b', 'c'])];
  it('have what is in a group below it', () => {
    expect(show(all)).toEqual(['a', 'out', '-in', '--b', '-c', 'd']);
    expect(show(all, '', ['in'])).toEqual(['a', 'out', '-in', '-c', 'd']);
  });
  it('are those that match and the groups around them while searching', () => expect(show(all, 'b', ['out'])).toEqual(['out', '-in', '--b']));
  it('are all there, each once, when groups lie in a circle', () => {
    const loop = [line('x', 'p'), line('y', 'q'), group('p', ['x', 'y'], 'q'), group('q', ['x', 'y'], 'p')];
    expect(show(loop).map((s) => s.replace(/-/g, '')).sort()).toEqual(['p', 'q', 'x', 'y']);
    expect(show(loop, 'x').map((s) => s.replace(/-/g, '')).sort()).toEqual(['p', 'q', 'x']);
  });
  it('come soon also with a thousand groups inside each other', () => {
    const deep = [line('x', 'g999'), ...Array.from({ length: 1000 }, (_, i) => group(`g${i}`, ['x'], i > 0 ? `g${i - 1}` : undefined)).reverse()];
    const t0 = performance.now();
    expect(show(deep, 'x')).toHaveLength(1001);
    expect(performance.now() - t0).toBeLessThan(500);
  });
});
