export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * Areas in proportion to `sizes` (largest first) that fill the box, as close to squares as they get:
 * a row along the shorter side takes one more as long as that makes its worst area squarer
 * (Bruls, Huizing, van Wijk: Squarified Treemaps, 2000).
 */
export function squarify(sizes: readonly number[], box: Box): Box[] {
  const total = sizes.reduce((a, b) => a + b, 0);
  const out: Box[] = [];
  if (!(total > 0) || box.w <= 0 || box.h <= 0) return sizes.map(() => ({ x: box.x, y: box.y, w: 0, h: 0 }));
  const scale = (box.w * box.h) / total;
  let { x, y, w, h } = box;
  for (let i = 0; i < sizes.length; ) {
    const side = Math.min(w, h);
    const largest = sizes[i] * scale;
    let sum = 0;
    let worst = Infinity;
    let end = i;
    while (end < sizes.length) {
      const area = sizes[end] * scale;
      const all = sum + area;
      const next = Math.max((side * side * largest) / (all * all), (all * all) / (side * side * area));
      if (next > worst) break;
      worst = next;
      sum = all;
      end++;
    }
    const last = end === sizes.length;
    const across = w >= h;
    // The last row takes what is left, so that rounding leaves no gap.
    const thick = last ? (across ? w : h) : sum / side;
    let at = 0;
    for (let k = i; k < end; k++) {
      const long = (sizes[k] * scale * side) / sum;
      out.push(across ? { x, y: y + at, w: thick, h: long } : { x: x + at, y, w: long, h: thick });
      at += long;
    }
    if (across) {
      x += thick;
      w -= thick;
    } else {
      y += thick;
      h -= thick;
    }
    i = end;
  }
  return out;
}

export interface Tile<T> {
  item: T;
  box: Box;
}
export interface Group<T> {
  id: string;
  /** With its heading */
  box: Box;
  /** Height of the heading; 0 where there is no room for one */
  head: number;
  tiles: Tile<T>[];
}

export const HEAD = 18;

/**
 * Items inside their groups, the largest group first. Items without a size are left out; with `alike`
 * all are as large as one another, the size decides on their order, and those without come last.
 */
export function layoutGroups<T>(items: readonly T[], size: (x: T) => number, groupOf: ((x: T) => string) | null, box: Box, alike = false): Group<T>[] {
  const known = (x: T): number => (size(x) > 0 && Number.isFinite(size(x)) ? size(x) : 0);
  const groups = new Map<string, { items: T[]; sum: number }>();
  for (const x of items) {
    const v = alike ? 1 : known(x);
    if (v === 0) continue;
    const id = groupOf?.(x) ?? '';
    const g = groups.get(id) ?? { items: [], sum: 0 };
    g.items.push(x);
    g.sum += v;
    groups.set(id, g);
  }
  const list = [...groups.entries()].sort((a, b) => b[1].sum - a[1].sum);
  const boxes = squarify(list.map(([, g]) => g.sum), box);
  return list.map(([id, g], i) => {
    const b = boxes[i];
    const head = groupOf && b.w > 46 && b.h > 60 ? HEAD : 0;
    const own = g.items.sort((x, y) => known(y) - known(x));
    const areas = squarify(own.map(alike ? () => 1 : size), { x: b.x, y: b.y + head, w: b.w, h: b.h - head });
    return { id, box: b, head, tiles: own.map((item, k) => ({ item, box: areas[k] })) };
  });
}

export const within = (b: Box, x: number, y: number): boolean => x >= b.x && y >= b.y && x < b.x + b.w && y < b.y + b.h;
