import type { TileObject } from '../../../net/types';
import type { Rgba } from '../../../ui/color';
import type { TableHandle } from '../commands';
import type { TileStyle } from './model';

/** What stands in a tile */
export interface TileHandle extends TableHandle {
  readonly kind: 'table' | 'chart';
  readonly el: HTMLElement;
  /** Some of its text is marked, which must not change now. */
  readonly marked: boolean;
  /** Of a chart that shows less than there is */
  readonly zoomed?: boolean;
  /** Shows all of a chart again. */
  reset?(): void;
  /** The columns of a table with heads, and whether they are to be seen */
  columns?(): Array<{ col: number; title: string; shown: boolean }>;
  toggleColumn?(col: number): void;
  update(of: TileObject, style: TileStyle, panel: Rgba): void;
  destroy(): void;
}
