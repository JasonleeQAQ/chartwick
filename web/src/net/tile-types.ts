/** Tiles of a script (`tile.*`): tables and charts beside the chart. */

export type TileFormat = 'price' | 'volume' | 'percent' | 'date' | 'time' | 'datetime';

export interface TileHead {
  title: string;
  format: TileFormat;
  sortable?: boolean;
  /** Not shown until it is asked for */
  hidden?: boolean;
}

/** Has a text, a number `v`, or a number that is none: `na` */
export interface TileCell {
  col: number;
  row: number;
  text?: string;
  v?: number;
  na?: boolean;
  tc?: string;
  bg?: string;
  tooltip?: string;
}

export interface TileTable {
  cols: number;
  rows: number;
  /** Lines between the columns too */
  grid?: boolean;
  heads?: TileHead[];
  cells: TileCell[];
}

export interface TilePlot {
  title?: string;
  style: 'line' | 'step' | 'columns' | 'area';
  color?: string;
  width: number;
  lineStyle?: 'dashed' | 'dotted';
  histbase?: number;
  /** By position on the x axis; there may be fewer than x values */
  y: Array<number | null>;
  /** Null where it is `color` */
  colors?: Array<string | null>;
}

export interface TileChart {
  /** With it x values are milliseconds, otherwise plain numbers */
  xFormat?: 'date' | 'time' | 'datetime';
  yFormat: 'price' | 'percent' | 'volume';
  precision: number;
  x: number[];
  plots: TilePlot[];
}

export interface TileObject {
  title: string;
  description?: string;
  table?: TileTable;
  chart?: TileChart;
}
