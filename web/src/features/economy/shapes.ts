import type { Continent } from './places';

/** The file made by scripts/world-map.py: lines that neighbours share, and for each country the lines of its rings */
export interface World {
  grid: number;
  /** Start, then steps, in degrees times `grid`: x0, y0, dx, dy … */
  lines: number[][];
  /** Code, a name of its own where the code has none, and its rings; a line that is written ~i goes backwards. */
  areas: Array<[string, string, number[][]]>;
}
export interface Shape {
  code: string;
  path: Path2D;
  /** x0, y0, x1, y1 of all of it */
  box: Box;
  /** Of its largest part: islands far away do not belong into a view of it */
  main: Box;
}
export type Box = [number, number, number, number];

const [A1, A2, A3, A4] = [1.340264, -0.081106, 0.000893, 0.003796];
/** Equal Earth (Šavrič, Patterson, Jenny 2018): countries are as large as they are, as a map of colours needs. */
export function project(lon: number, lat: number): [number, number] {
  const a = Math.asin((Math.sqrt(3) / 2) * Math.sin((lat * Math.PI) / 180));
  const [a2, a6] = [a * a, a ** 6];
  const x = (2 * Math.sqrt(3) * ((lon * Math.PI) / 180) * Math.cos(a)) / (3 * (9 * A4 * a6 * a2 + 7 * A3 * a6 + 3 * A2 * a2 + A1));
  return [x, -(A4 * a6 * a2 * a + A3 * a6 * a + A2 * a2 * a + A1 * a)];
}

/** Points of all lines on the plane */
export function linesOf(w: World): Array<Array<[number, number]>> {
  return w.lines.map((l) => {
    let [x, y] = [l[0], l[1]];
    const out = [project(x / w.grid, y / w.grid)];
    for (let i = 2; i < l.length; i += 2) {
      x += l[i];
      y += l[i + 1];
      out.push(project(x / w.grid, y / w.grid));
    }
    return out;
  });
}
/** The points of a ring, each once */
export function ringOf(lines: ReadonlyArray<ReadonlyArray<[number, number]>>, ring: readonly number[]): Array<[number, number]> {
  return ring.flatMap((ref) => {
    const l = ref < 0 ? [...lines[~ref]].reverse() : lines[ref];
    return l.slice(0, -1);
  });
}
export const boxOf = (points: ReadonlyArray<[number, number]>): Box => {
  const box: Box = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, y] of points) {
    if (x < box[0]) box[0] = x;
    if (y < box[1]) box[1] = y;
    if (x > box[2]) box[2] = x;
    if (y > box[3]) box[3] = y;
  }
  return box;
};
export const join = (boxes: readonly Box[]): Box => [Math.min(...boxes.map((b) => b[0])), Math.min(...boxes.map((b) => b[1])), Math.max(...boxes.map((b) => b[2])), Math.max(...boxes.map((b) => b[3]))];

export interface Shapes {
  areas: Shape[];
  /** All borders and coasts, each once */
  borders: Path2D;
  box: Box;
}

export function shapesOf(w: World): Shapes {
  const lines = linesOf(w);
  const borders = new Path2D();
  for (const l of lines) l.forEach(([x, y], i) => (i ? borders.lineTo(x, y) : borders.moveTo(x, y)));
  const areas = w.areas.map(([code, , rings]): Shape => {
    const path = new Path2D();
    const boxes = rings.map((ring) => {
      const points = ringOf(lines, ring);
      points.forEach(([x, y], i) => (i ? path.lineTo(x, y) : path.moveTo(x, y)));
      path.closePath();
      return boxOf(points);
    });
    const size = (b: Box): number => (b[2] - b[0]) * (b[3] - b[1]);
    const main = boxes.reduce((a, b) => (size(b) > size(a) ? b : a));
    return { code, path, box: join(boxes), main };
  });
  return { areas, borders, box: join(areas.map((a) => a.box)) };
}

/** West, north, east, south of what is shown of a continent */
const PARTS = { af: [-20, 38, 55, -36], as: [28, 55, 148, -11], eu: [-24, 71, 45, 34], na: [-165, 74, -52, 7], oc: [112, 4, 179, -48], sa: [-84, 13, -34, -56] } as const;
export function partOf(c: Continent): Box {
  const [w, n, e, s] = PARTS[c];
  return boxOf([w, (w + e) / 2, e].flatMap((lon) => [project(lon, n), project(lon, 0), project(lon, s)]).filter(([, y]) => y >= project(0, n)[1] - 1e-9 && y <= project(0, s)[1] + 1e-9));
}

let world: Promise<Shapes> | null = null;
/** The shapes are loaded with the first map. As text: the compiler need not look through 12,000 points. */
export function askShapes(): Promise<Shapes> {
  world ??= import('./world.json?raw').then((m) => shapesOf(JSON.parse(m.default) as World));
  world.catch(() => (world = null));
  return world;
}
