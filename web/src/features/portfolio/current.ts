import type { Desk } from './desk';

/** What the open tab of the page can give away */
export interface Shown {
  title: string;
  table(): { head: string[]; rows: Array<Array<string | number | null>> };
  image?(): HTMLCanvasElement;
}

let now: Desk | null = null;
let view: Shown | null = null;

/** The page that is open, null when there is none */
export const desk = (): Desk | null => now;
export const setDesk = (d: Desk | null): void => void (now = d);
export const shown = (): Shown | null => view;
export const setShown = (s: Shown | null): void => void (view = s);
