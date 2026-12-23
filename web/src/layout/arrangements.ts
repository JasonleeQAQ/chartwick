/** How cells share the area: a cell, or a row / column of further parts. */
export type Tree = 'cell' | { dir: 'row' | 'col'; kids: Tree[] };

export interface Arrangement {
  id: string;
  tree: Tree;
}

const row = (...kids: Tree[]): Tree => ({ dir: 'row', kids });
const col = (...kids: Tree[]): Tree => ({ dir: 'col', kids });
const some = (n: number): Tree[] => Array.from({ length: n }, () => 'cell');
const rowOf = (n: number): Tree => (n === 1 ? 'cell' : row(...some(n)));
const colOf = (n: number): Tree => (n === 1 ? 'cell' : col(...some(n)));
const grid = (rows: number, cols: number): Tree => col(...Array.from({ length: rows }, () => rowOf(cols)));

/** Every arrangement, by number of cells. A new one is one more entry. */
export const ARRANGEMENTS: readonly Arrangement[] = [
  { id: '1', tree: 'cell' },
  { id: '2v', tree: rowOf(2) },
  { id: '2h', tree: colOf(2) },
  { id: '3v', tree: rowOf(3) },
  { id: '3h', tree: colOf(3) },
  { id: '3l', tree: row('cell', colOf(2)) },
  { id: '3r', tree: row(colOf(2), 'cell') },
  { id: '3t', tree: col('cell', rowOf(2)) },
  { id: '3b', tree: col(rowOf(2), 'cell') },
  { id: '4', tree: grid(2, 2) },
  { id: '4v', tree: rowOf(4) },
  { id: '4h', tree: colOf(4) },
  { id: '4l', tree: row('cell', colOf(3)) },
  { id: '4r', tree: row(colOf(3), 'cell') },
  { id: '4t', tree: col('cell', rowOf(3)) },
  { id: '4b', tree: col(rowOf(3), 'cell') },
  { id: '4c', tree: row(colOf(2), colOf(2)) },
  { id: '4p', tree: row('cell', 'cell', colOf(2)) },
  { id: '4q', tree: row(colOf(2), 'cell', 'cell') },
  { id: '5t', tree: col(rowOf(2), rowOf(3)) },
  { id: '5b', tree: col(rowOf(3), rowOf(2)) },
  { id: '5l', tree: row('cell', grid(2, 2)) },
  { id: '5r', tree: row(grid(2, 2), 'cell') },
  { id: '5v', tree: rowOf(5) },
  { id: '5h', tree: colOf(5) },
  { id: '5a', tree: col('cell', rowOf(4)) },
  { id: '5e', tree: col(rowOf(4), 'cell') },
  { id: '5p', tree: row('cell', colOf(4)) },
  { id: '5q', tree: row(colOf(4), 'cell') },
  { id: '5c', tree: row(colOf(2), colOf(3)) },
  { id: '5d', tree: row(colOf(3), colOf(2)) },
  { id: '6', tree: grid(2, 3) },
  { id: '6h', tree: grid(3, 2) },
  { id: '6l', tree: row('cell', colOf(5)) },
  { id: '6v', tree: rowOf(6) },
  { id: '6w', tree: colOf(6) },
  { id: '6t', tree: col(rowOf(2), rowOf(4)) },
  { id: '6b', tree: col(rowOf(4), rowOf(2)) },
  { id: '7', tree: col(rowOf(3), rowOf(4)) },
  { id: '7b', tree: col(rowOf(4), rowOf(3)) },
  { id: '7l', tree: row('cell', grid(3, 2)) },
  { id: '7v', tree: rowOf(7) },
  { id: '8', tree: grid(2, 4) },
  { id: '8h', tree: grid(4, 2) },
  { id: '8v', tree: rowOf(8) },
  { id: '8w', tree: colOf(8) },
  { id: '9', tree: grid(3, 3) },
  { id: '9v', tree: rowOf(9) },
  { id: '9h', tree: colOf(9) },
  { id: '9l', tree: row('cell', grid(4, 2)) },
  { id: '10', tree: grid(2, 5) },
  { id: '11', tree: col(rowOf(5), rowOf(6)) },
  { id: '12', tree: grid(3, 4) },
  { id: '12h', tree: grid(4, 3) },
  { id: '13', tree: col(rowOf(4), rowOf(4), rowOf(5)) },
  { id: '14', tree: grid(2, 7) },
  { id: '15', tree: grid(3, 5) },
  { id: '16', tree: grid(4, 4) },
  { id: '16w', tree: grid(2, 8) },
];

const byId = new Map(ARRANGEMENTS.map((a) => [a.id, a]));
export const arrangement = (id: string | undefined): Arrangement => byId.get(id ?? '') ?? ARRANGEMENTS[0];

export const cellCount = (t: Tree): number => (t === 'cell' ? 1 : t.kids.reduce((n, k) => n + cellCount(k), 0));

/** Position as shares (0–1) of the whole area. */
export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Divider extends Box {
  dir: 'row' | 'col';
  /** Which part it belongs to, and the kid before it */
  path: string;
  index: number;
  /** Share of the area its part spans in the direction it moves */
  span: number;
}

/** Relative sizes of the kids of each part, by path ('' is the root, '1.0' the first kid of its second). */
export type Sizes = Record<string, number[]>;

export const partSizes = (sizes: Sizes | undefined, path: string, n: number): number[] => {
  const s = sizes?.[path];
  const ok = Array.isArray(s) && s.length === n && s.every((v) => Number.isFinite(v) && v > 0);
  const list = ok ? s : Array.from({ length: n }, () => 1);
  const sum = list.reduce((a, b) => a + b, 0);
  return list.map((v) => v / sum);
};

/** Boxes of the cells, in reading order of the tree, and the dividers between them. */
export function layOut(tree: Tree, sizes?: Sizes): { cells: Box[]; dividers: Divider[] } {
  const cells: Box[] = [];
  const dividers: Divider[] = [];
  const walk = (t: Tree, box: Box, path: string): void => {
    if (t === 'cell') {
      cells.push(box);
      return;
    }
    const shares = partSizes(sizes, path, t.kids.length);
    let at = 0;
    t.kids.forEach((kid, i) => {
      const part = shares[i];
      const inner: Box =
        t.dir === 'row'
          ? { x: box.x + at * box.w, y: box.y, w: part * box.w, h: box.h }
          : { x: box.x, y: box.y + at * box.h, w: box.w, h: part * box.h };
      at += part;
      walk(kid, inner, path ? `${path}.${i}` : String(i));
      if (i === t.kids.length - 1) return;
      dividers.push({
        dir: t.dir,
        path,
        index: i,
        span: t.dir === 'row' ? box.w : box.h,
        ...(t.dir === 'row'
          ? { x: inner.x + inner.w, y: box.y, w: 0, h: box.h }
          : { x: box.x, y: inner.y + inner.h, w: box.w, h: 0 }),
      });
    });
  };
  walk(tree, { x: 0, y: 0, w: 1, h: 1 }, '');
  return { cells, dividers };
}

/** The dividers that lie on one line with this one, itself among them. */
export const inLine = (all: readonly Divider[], i: number): Divider[] => {
  const at = (d: Divider): number => (d.dir === 'row' ? d.x : d.y);
  return all.filter((d) => d.dir === all[i].dir && Math.abs(at(d) - at(all[i])) < 0.005);
};

const LEAST = 0.08;

/** Sizes after a divider moved by `delta` (share of the whole area). */
export function moveDivider(tree: Tree, sizes: Sizes | undefined, d: Divider, delta: number): Sizes {
  let part: Tree = tree;
  for (const i of d.path ? d.path.split('.').map(Number) : []) {
    if (part !== 'cell') part = part.kids[i];
  }
  if (part === 'cell') return sizes ?? {};
  const list = partSizes(sizes, d.path, part.kids.length);
  const both = list[d.index] + list[d.index + 1];
  const first = Math.max(Math.min(LEAST, both / 2), Math.min(both - Math.min(LEAST, both / 2), list[d.index] + delta / d.span));
  list[d.index] = first;
  list[d.index + 1] = both - first;
  return { ...sizes, [d.path]: list.map((v) => Math.round(v * 1e4) / 1e4) };
}
