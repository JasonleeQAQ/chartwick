/** Which columns of the tables in tiles the user has shown or hidden, in this browser. */
const KEY = 'chartwick.tileColumns';
const MOST = 60;

type All = Record<string, Record<string, boolean>>;

function read(): All {
  try {
    const all: unknown = JSON.parse(localStorage.getItem(KEY) ?? '{}');
    return typeof all === 'object' && all !== null && !Array.isArray(all) ? (all as All) : {};
  } catch {
    return {};
  }
}

export function keptColumns(tile: string): Map<number, boolean> {
  const of = Object.entries(read()[tile] ?? {});
  return new Map(of.filter(([, on]) => typeof on === 'boolean').map(([col, on]) => [Number(col), on]));
}

export function keepColumns(tile: string, own: ReadonlyMap<number, boolean>): void {
  const { [tile]: _, ...rest } = read();
  const all = Object.entries(rest).slice(-(MOST - 1));
  if (own.size > 0) all.push([tile, Object.fromEntries(own)]);
  try {
    if (all.length > 0) localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(all)));
    else localStorage.removeItem(KEY);
  } catch {
    // Without a place to keep them they hold until the page is left.
  }
}
