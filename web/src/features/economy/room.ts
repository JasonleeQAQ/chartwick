import type { Got } from './data';
import type { Figures, Indicator } from './model';
import type { EconomyView } from './state';

/** The rows as they are shown, for the clipboard and for a file */
export interface Sheet {
  name: string;
  head: string[];
  rows: Array<Array<string | number | null>>;
}
/** What the parts of the page share */
export interface Room {
  view(): EconomyView;
  /** All indicators, empty until they are known */
  list(): readonly Indicator[];
  got(): Got<Figures>;
  /** The period that is shown, counted from the first of the indicator */
  at(): number;
  setAt(i: number | null): void;
  /** The only step of the legend that is shown */
  step: number | null;
  /** The country that is marked on the map and in the list */
  marked: string;
}
/** The map, the table or the page of a country */
export interface Part {
  el: HTMLElement;
  draw(): void;
  destroy(): void;
  sheet(which?: Which): Sheet | null;
  image(): HTMLCanvasElement | null;
  /** Of the map */
  goTo?(what: string | null): void;
  zoom?(by: number): void;
  zoomed?(): boolean;
}
/** The table of all countries, or the picture of some of them over time */
export type Which = 'table' | 'lines';
/** What the menu on a country is about */
export interface PlaceData {
  code: string;
  /** Its value as text, and all of its row */
  value?: string;
  line?: string;
}
