/** What the small map of a script shows: whole lines, a few pixels high each. */
export interface MapWindow {
  /** First line shown, from 1; a fraction where the map stands between two */
  first: number;
  /** Lines that fit */
  rows: number;
}

/**
 * Which lines the map shows while the text stands at a part (0 to 1) of its way: all of them when they fit,
 * else the first at the top of the text and the last at its end.
 */
export function mapWindow(lines: number, height: number, row: number, part: number): MapWindow {
  const rows = height / row;
  return { first: 1 + Math.max(0, lines - rows) * Math.min(1, Math.max(0, part)), rows };
}

/** The line at a height of the map */
export const lineAt = (w: MapWindow, y: number, row: number, lines: number): number => Math.min(lines, Math.max(1, Math.floor(w.first + y / row)));

/** How far the text goes for each pixel that its window is dragged down the map. */
export function dragStep(scrollRoom: number, lines: number, height: number, row: number, windowHeight: number): number {
  const way = Math.min(height, lines * row) - windowHeight;
  return way > 0 ? scrollRoom / way : 0;
}
