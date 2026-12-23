export type DiffRow = { kind: 'same' | 'del' | 'add'; text: string; a?: number; b?: number };

/** Line differences between two texts (longest common subsequence); long texts are compared after cutting equal ends. */
export function diffLines(a: string, b: string): DiffRow[] {
  const x = a.split('\n');
  const y = b.split('\n');
  let start = 0;
  while (start < x.length && start < y.length && x[start] === y[start]) start++;
  let end = 0;
  while (end < x.length - start && end < y.length - start && x[x.length - 1 - end] === y[y.length - 1 - end]) end++;
  const out: DiffRow[] = [];
  for (let i = 0; i < start; i++) out.push({ kind: 'same', text: x[i], a: i + 1, b: i + 1 });
  middle(x.slice(start, x.length - end), y.slice(start, y.length - end), start, out);
  for (let i = end; i > 0; i--) out.push({ kind: 'same', text: x[x.length - i], a: x.length - i + 1, b: y.length - i + 1 });
  return out;
}

/** Above this many pairs the changed part is shown as removed and added as a whole. */
const MOST = 4_000_000;

function middle(x: string[], y: string[], at: number, out: DiffRow[]): void {
  const [n, m] = [x.length, y.length];
  const del = (i: number): number => out.push({ kind: 'del', text: x[i], a: at + i + 1 });
  const add = (i: number): number => out.push({ kind: 'add', text: y[i], b: at + i + 1 });
  if (n * m > MOST) {
    x.forEach((_, i) => del(i));
    y.forEach((_, i) => add(i));
    return;
  }
  const w = m + 1;
  const len = new Uint32Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--) {
    for (let k = m - 1; k >= 0; k--) len[i * w + k] = x[i] === y[k] ? len[(i + 1) * w + k + 1] + 1 : Math.max(len[(i + 1) * w + k], len[i * w + k + 1]);
  }
  let i = 0;
  let k = 0;
  while (i < n || k < m) {
    if (i < n && k < m && x[i] === y[k]) {
      out.push({ kind: 'same', text: x[i], a: at + ++i, b: at + ++k });
    } else if (k >= m || (i < n && len[(i + 1) * w + k] >= len[i * w + k + 1])) del(i++);
    else add(k++);
  }
}

/** Runs of equal lines longer than twice `around` become one gap (null). */
export function hunks(rows: readonly DiffRow[], around = 3): Array<DiffRow | null> {
  const near = new Uint8Array(rows.length);
  rows.forEach((r, i) => {
    if (r.kind !== 'same') near.fill(1, Math.max(0, i - around), i + around + 1);
  });
  const out: Array<DiffRow | null> = [];
  rows.forEach((r, i) => {
    if (near[i]) out.push(r);
    else if (out.at(-1) !== null) out.push(null);
  });
  return out;
}
